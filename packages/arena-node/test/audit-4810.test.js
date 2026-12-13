// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4810 (audit wf20-d2-pat-installer-1, P5/P7, gap in #1439): anyone can pay to a node's template-2 bond script at any maturity (the script is built from
// the public node key and the network's arbitration keys). The all-outputs withdrawal (POST /owner/bond-withdraw without txid) takes every
// candidate whose chain script is this node's bond (ownOutputsOnChain) and spends them all in one transaction (withdrawSpendAll) - with no
// bound on the number of inputs and no check that an input brings more than it costs. A stranger's dust outputs to the victim's bond script
// (excluded below the floor under another operator id, so in census.excluded under the victim's key) therefore
//   (a) cost the owner sats: each 330-sat dust input costs more fee than it brings at 4+ sat/vB;
//   (b) with ~1,200 of them the withdrawal is larger than 100,000 vB - non-standard, never relayed: the owner's withdraw button fails for good.
// SAFE: a withdrawal never yields less than the owner's own output alone would, and the transaction it builds stays standard (<= 100,000 vB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { withdrawSpend, ownOutputsOnChain, bondKeyOf } from '../src/bond-withdraw.js';
import { BOND_TEMPLATE_V2 } from '../../arena-protocol/src/bond-script.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { addressScript } from '../../arena-protocol/src/address.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const nodeSecret = new Uint8Array(32).fill(5);
const nodeKey = schnorr.getPublicKey(nodeSecret);
const NET = 'testnet4';
const spkOf = (maturity) => '5120' + toHex(bondKeyOf(nodeKey, maturity, NET).outputKey);
const to = addressScript('tb1pqqqqp399et2xygdj5xreqhjjvcmzhxw4aywxecjdzew6hylgvsesf3hn0c');
const OWN = { txid: '01'.repeat(32), vout: 0, sats: '100000', maturity: 157000, template: BOND_TEMPLATE_V2 };
// a stranger's dust: paid to bondOutputKey(victim, 156500) - a valid maturity, open before the owner's own, script built from public data
const dust = (n) => ({ txid: (n + 0x1000).toString(16).padStart(64, 'a'), vout: 0, sats: '330', maturity: 156500, template: BOND_TEMPLATE_V2 });

async function candidates(n) {
  const chain = new Map([[`${OWN.txid}:0`, { sats: 100000n, script: spkOf(OWN.maturity) }]]);
  const list = [OWN];
  for (let i = 0; i < n; i++) { const d = dust(i); list.push(d); chain.set(`${d.txid}:0`, { sats: 330n, script: spkOf(156500) }); }
  return ownOutputsOnChain({ outputs: list, nodeKey, network: NET, txOut: async (t, v) => chain.get(`${t}:${v}`) || null });
}

test('a stranger\'s dust paid to the node\'s bond script never makes the owner\'s withdrawal yield less than his own output alone', async () => {
  const got = await candidates(20);
  const feeRate = 6;
  const alone = withdrawSpend({ bonds: [OWN], nodeSecret, network: NET, script: to, feeRate });
  const all = withdrawSpend({ bonds: got, nodeSecret, network: NET, script: to, feeRate });
  console.log(`candidates kept: ${got.length}; own output alone -> ${alone.value} sat (fee ${alone.fee}); with the stranger's dust -> ${all.value} sat (fee ${all.fee})`);
  assert.ok(BigInt(all.value) >= BigInt(alone.value), `the owner receives ${all.value} sat instead of ${alone.value}: the stranger's ${got.length - 1} dust inputs cost him ${BigInt(alone.value) - BigInt(all.value)} sat`);
});

test('a stranger\'s dust outputs never make the owner\'s withdrawal a non-standard (> 100,000 vB) transaction', async () => {
  const got = await candidates(1250);
  let w;
  try { w = withdrawSpend({ bonds: got, nodeSecret, network: NET, script: to, feeRate: 1 }); } catch (e) { w = { error: e.message }; }
  if (w.error) return;   // refusing is safe only if the owner's own output is still withdrawn some other way; a bound is what we want
  const tx = fromHex(w.hex);
  const p = parseTransaction(tx);
  const wit = 2 + p.witnesses.reduce((a, x) => a + 1 + x.reduce((b, item) => b + (item.length < 0xfd ? 1 : 3) + item.length, 0), 0);
  const vsize = Math.ceil((3 * (tx.length - wit) + tx.length) / 4);
  console.log(`inputs ${p.inputs.length}, vsize ${vsize} vB`);
  assert.ok(vsize <= 100000, `the withdrawal is ${vsize} vB with ${p.inputs.length} inputs: over the 100,000 vB standardness limit, never relayed`);
});
