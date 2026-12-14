// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q93 update-census-1 (versions that disagree, P8/P4): from protocol 19 a seat's census lets a node's NEWEST
// advertisement over all its outputs decide every output (census.js newestPerNode, the d.own branch: "a newer bond beats an older
// update"/"another output's own (newer) advertisement"). The page's census check (client-committee.js entryFromEvidence) never applies
// that rule: an output without its own update keeps the roles/games/version of the body it committed to. A node that upgrades by
// "Add to bond" (#544) - its second output's advertisement announcing a new role set, game list or protocol version - therefore makes
// the client's census root differ from the root every seat wrote into the round: every client refuses every round of that census.
// SAFE: the census the seats derive (and hand as evidence) checks on the client: censusFromEvidence answers ok with the seats' root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { keyFor, bondFor } from './curve.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { bondSetFor } from '../src/curve.js';
import { censusFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const TIP = HEIGHT + 10;
const FROM = HEIGHT - 20;
const VERSION = 19;

const advertFor = (n, roles, over = {}) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [VERSION], roles, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n, ...over,
});
const bondOf = (n, roles, seq = 0, over = {}) => {
  const advert = advertFor(n, roles, over);
  const signature = schnorr.sign(advertId(advert), new Uint8Array(32).fill(n));
  return bondTransaction(advert, { previousTxid: b32(0xa0 + n + 0x10 * seq), previousVout: seq, outputKey: bondFor(keyFor(n)), signature, value: 60000 });
};
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

function run(bonds, laterBonds) {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : h === FROM + 2 ? laterBonds : [] });
  const view = chainOf(blocks, FROM);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const contract = { networkId: NETWORK_ID_REGTEST, protocolVersion: VERSION, censusHeight: HEIGHT, censusConfirmations: 6, bondMinSats: 50000n };
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'),
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; }, verifyUpdate: verify });
  assert.equal(census.ok, true, census.why);
  // GET /census evidence, as roster.censusEvidenceFor builds it: each entry's bond transaction proved into its block
  const evidence = census.entries.map((e) => {
    const want = toHex(e.txid);
    for (const block of view.blocks) {
      const txids = block.transactions.map((raw) => parseTransaction(raw).txid);
      const position = txids.findIndex((t) => toHex(t) === want);
      if (position >= 0) return { transaction: toHex(block.transactions[position]), position, branch: merkleBranchOf(txids, position).map(toHex) };
    }
    throw new Error('not in the view');
  });
  const client = censusFromEvidence(evidence, { contract: { ...contract, censusRoot: census.root },
    headers: view.blocks.map((b) => b.header), firstHeight: view.firstHeight, bond: bondSetFor('regtest'), verify });
  return { census, client };
}

test('wf1489 q93 update-census-1: baseline - one bond per node, seats and client agree', () => {
  const { client } = run([1, 2, 3, 4].map((n) => bondOf(n, ['game', 'settlement'])), []);
  assert.equal(client.ok, true, client.why);
});

test('wf1489 q93 update-census-1: a node that adds a second bond announcing a new role set keeps the client\'s census root equal to the seats\'', () => {
  // node 1's first bond (block FROM) serves 'game' only; its "Add to bond" output two blocks later announces game + settlement
  const first = [1, 2, 3, 4].map((n) => bondOf(n, n === 1 ? ['game'] : ['game', 'settlement']));
  const added = [bondOf(1, ['game', 'settlement'], 1, { timestamp: 1788700600000n })];
  const { census, client } = run(first, added);
  const node1 = census.entries.filter((e) => toHex(e.pubkey) === toHex(keyFor(1)));
  console.log('  MEASURED q93-1:', JSON.stringify({ seatEntries: census.entries.length, node1Roles: node1.map((e) => e.roles), clientOk: client.ok, why: client.why }));
  assert.equal(client.ok, true, `the client refuses the seats' census: ${client.why}`);
});

test('wf1489 q93 update-census-1: a node upgrading its protocol version by a second bond is not refused by the client while every seat counts it', () => {
  // node 1's first bond speaks only protocol 18 (the release before); its added output speaks 19 - the seats count both outputs
  const first = [1, 2, 3, 4].map((n) => bondOf(n, ['game', 'settlement'], 0, n === 1 ? { protocolVersions: [18] } : {}));
  const added = [bondOf(1, ['game', 'settlement'], 1, { timestamp: 1788700600000n })];
  const { census, client } = run(first, added);
  console.log('  MEASURED q93-1 version:', JSON.stringify({ seatEntries: census.entries.length, clientOk: client.ok, why: client.why }));
  assert.equal(client.ok, true, `the client refuses the seats' census: ${client.why}`);
});
