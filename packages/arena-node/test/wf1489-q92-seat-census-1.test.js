// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 seat-census-1 (P1/P5, bypass of #3676's per-proposer window): a proposal's `blockHash` is the poster's word, not signed by
// the proposer. The #3676 budget (BONDED_CENSUS_KEYS = 2 new (network, height) keys a minute per proposer, door and pull apart) is
// charged BEFORE the deposit is found in the named block. One malicious census seat lists an honest bonded proposer's GENUINE proposal
// at its GET /proposals twice, each copy naming another real block (and its own made-up `id`, so the pull's dedupe passes both): the
// honest seat's pull charges both heights to the honest proposer's window, finds no deposit there (422), and when the honest seats'
// listings of the same proposal (the right block) come next in the same minute, the third key is refused with 503 - the proposal is
// never taken from the pull. Every pass (10 min) the malicious seat is asked first again.
// SAFE: copies naming blocks that do not hold the proposer's deposit do not keep the honest copy of the same proposal from being taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals } from '../src/proposals.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, decodeConfigProposalBody, CLASS, SCHEDULES, configHashOf } from '../../arena-protocol/src/ballot.js';
import { depositOutputsExpected } from '../../arena-protocol/src/ballot-chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const le = (n, bytes) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const tx = (outs) => Uint8Array.from([...le(2, 4), 1, ...new Uint8Array(32).fill(7), ...le(0, 4), 0, ...le(0xffffffff, 4),
  outs.length, ...outs.flatMap((o) => [...le(o.sats, 8), o.script.length, ...o.script]), ...le(0, 4)]);
const secret = new Uint8Array(32).fill(1); const proposer = schnorr.getPublicKey(secret);
const pk = (i) => Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(32).fill(i))]);
const SET = [{ recipientPk: pk(2), shareBps: 6000, label: 'a' }, { recipientPk: pk(3), shareBps: 4000, label: 'b' }];
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const NET = new Uint8Array(32).fill(0x4e);

test('wf1489 q92 seat-census-1: one seat relisting an honest proposal under other block hashes does not keep the honest copy out of the pull', async () => {
  const want = depositOutputsExpected(1000, SET);
  const raw = tx(want.outputs.map((o) => ({ sats: o.sats, script: o.script })));
  const p = { networkId: NET, parent: new Uint8Array(32).fill(0x10), configHash: configHashOf(Uint8Array.of(1, 2, 3)), config: Uint8Array.of(1, 2, 3),
    class: CLASS.DESIGN, activationHeight: 208, proposer, depositTxid: Uint8Array.from(parseTransaction(raw).txid) };
  const hex = toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...schnorr.sign(proposalBodyId(p), secret)]));
  const b = fromHex(hex); const id = toHex(proposalId({ ...decodeConfigProposalBody(b.subarray(0, b.length - 64)), signature: b.slice(b.length - 64) }));
  const txid = toHex(Uint8Array.from(p.depositTxid).reverse());
  // the real chain: the deposit is in BLOCK (height 200); OTHER1 / OTHER2 are other real blocks of the same chain
  const BLOCK = 'bb'.repeat(32), OTHER1 = 'c1'.repeat(32), OTHER2 = 'c2'.repeat(32);
  const heights = { [BLOCK]: 200, [OTHER1]: 150, [OTHER2]: 160 };
  const bonded = [{ pubkey: proposer, bondSats: 100000000n }, { pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(9)), bondSats: 100000000n }];
  const seat = createProposals({
    confirmedTx: async (t, block) => (block === BLOCK && t === txid ? { raw, height: 200 } : null),
    blockHeightOf: async (h) => (h in heights ? heights[h] : null),
    censusAt: async () => bonded, censusNow: () => bonded,
    recipientsFor: (net) => (net === toHex(NET) ? SET : null), lowestBondMinSatsFor: () => 100000n, verify, schedule: SCHEDULES.regtest,
    store: { read: () => [], write: () => {} } });
  // the malicious seat's GET /proposals, asked first: the honest proposal's bytes, each copy naming a block that does not hold its deposit
  if (!process.env.Q92_CONTROL) await seat.pull([
    { id: 'a1', proposal: hex, blockHash: OTHER1, publishedAt: 150 },
    { id: 'a2', proposal: hex, blockHash: OTHER2, publishedAt: 160 },
  ], { from: 'http://malicious.seat' });
  // the honest seats' GET /proposals, asked next in the same pass: the same proposal, the block its deposit confirmed in
  const direct = [];
  const took = await seat.pull([{ id, proposal: hex, blockHash: BLOCK, publishedAt: 200 }], { from: 'http://honest.seat' });   // kanban #4263: the listing seat named, as server.js pullProposals does
  // what the same add answers (the pull swallows its reason)
  const again = await seat.add({ proposal: hex, blockHash: BLOCK }, { own: 'peer' });
  direct.push(again.status, again.why || '');
  console.log(`  honest listing pulled: took ${took}; the same add now answers ${direct[0]} ${String(direct[1]).slice(0, 110)}`);
  assert.equal(took, 1, `the honest copy of a bonded proposer's proposal was not taken from the pull after one seat listed it under two other block hashes (add answers ${direct[0]}: ${direct[1]})`);
});
