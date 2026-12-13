// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4817 (audit wf20 f0-reorg-gossip-1): regression test for the publication-check cache key.
// wf20 f0-reorg-gossip-1 - A REORG THAT TAKES A ROUND'S PUBLICATION BACK LEAVES IT CREDITED AS SERVED (gap in #4315, reorg side of #4147).
// Roster#publishedBelowBeacon keeps its answer under `id:committeeTime:confirmations:firstHeight:blocks.length` - the view's EXTENT, not its blocks.
// A complete round view (main.js chainFor) ends at beacon + depth and is read again whole after a reorg (#4147), to the same first height and the
// same length whenever the new branch's beacon sits at the same height. The key is then unchanged and the old branch's answer is returned for good:
// a round whose publication the reorg took back (or re-mined at/after the beacon) stays "published below its beacon" at this seat, so drawnOfServed
// credits it in every GET /served merge, while the page (servedPublicationHolds on fresh headers) and a seat that first asked after the reorg do not.
// Safe behaviour: after the view's blocks change, the publication check answers for the chain the view now holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { Roster } from '../src/roster.js';
import { chainOf, publicationOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import * as clientCommittee from '../../arena-protocol/src/client-committee.js';
// the page's check (kanban #4315); none on a tree before it, so that test fails there by name
const servedPublicationHolds = clientCommittee.servedPublicationHolds || (() => { throw new Error('no servedPublicationHolds: the page proves no publication (before #4315)'); });
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { keyFor, bondFor } from './curve.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
// the nextblock package is not in this tree: the contract's game fields are plain test values (publishedBelowBeacon reads none of them)
const TRUCK_CORE_HASH = new Uint8Array(32).fill(0x31), TRUCK_V3_CONFIG_HASH = new Uint8Array(32).fill(0x32), NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x33), BLOCK_TICKS = 32;
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { mergeServedRounds, servedNodes } from '../../arena-protocol/src/served-nodes.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
const HOSTED = [];

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const NOW = Number(BigInt(FIRST_TIME + 40 * SPACING) * 1000n);

const contractFor = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)], ...over,
});
const ALL = ['game', 'verify', 'settlement'];
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [1], roles: ALL, hostedGames: [NEXTBLOCK_GAME_ID],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n) => bondTransaction(advertFor(n), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000 });

const HONEST = [1, 2, 3, 4, 5, 6, 7];
const COLLUDERS = [8, 9];
const BONDS = [...HONEST, ...COLLUDERS].map(bondOf);
const chainWith = (extra = []) => { const blocks = []; for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : h === FROM + 5 ? extra : [] }); return chainOf(blocks, FROM); };
const bare = chainWith();
const censusRoot = (() => {
  const contract = decodeRoundContract(encodeRoundContract(contractFor()));
  const byTxid = new Map();
  for (const block of bare.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const c = deriveCensus(bare, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(c.ok, true, c.why);
  assert.equal(c.entries.length, HONEST.length + COLLUDERS.length);
  return c.root;
})();
// the network's rounds, published in block FROM + 5 (below every beacon here): a duty-posted free round and a paid round; a hand-made free round is not
const contractOf = (over) => decodeRoundContract(encodeRoundContract(contractFor({ censusRoot, ...over })));
const POSTED_FREE = contractOf({ entryCloseMs: COMMITTEE_TIME + 900001n });
const PAID = contractOf({ entryCloseMs: COMMITTEE_TIME + 900002n, stakeMsat: 1000000n });
const HAND_MADE = contractOf({ entryCloseMs: COMMITTEE_TIME + 900003n });
const PUBS = [publicationOf(POSTED_FREE), publicationOf(PAID)];
const chain = chainWith(PUBS);
const headers = chain.blocks.map((b) => b.header);
const beaconOf = (contract) => {
  const named = beaconFromChain(contract, { headers, firstHeight: chain.firstHeight });
  if (!named.ok) throw new Error('no beacon: ' + named.why);
  return { hash: named.hash, height: named.height, timeMs: named.timeMs };
};
const nOf = new Map([...HONEST, ...COLLUDERS].map((n) => [toHex(keyFor(n)).toLowerCase(), n]));
const fromMs = NOW - 3600000, toMs = NOW + 3600000;
const finalOf = (n, rid) => signFinalSig({ roundId: rid, entryId: b32(0xe1), runId: b32(0x77), signerPubkey: keyFor(n), signedAtMs: BigInt(NOW) },
  (m) => schnorr.sign(m, new Uint8Array(32).fill(n)));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };


test('f0-reorg-gossip-1: a publication taken back by a same-length reorg is no longer published below its beacon', () => {
  let view = chain;   // the branch holding both publications at FROM + 5
  const round = new Round(openStore(), () => NOW, { plugins: HOSTED });
  const beaconIn = (v, contract) => { const n = beaconFromChain(contract, { headers: v.blocks.map((b) => b.header), firstHeight: v.firstHeight }); if (!n.ok) throw new Error(n.why); return { hash: n.hash, height: n.height, timeMs: n.timeMs }; };
  const roster = new Roster(round, { chainFor: () => view, randomnessFor: ({ contract }) => beaconIn(view, contract) });
  const rid = roundIdOf(PAID);
  const before = roster.publishedBelowBeacon(rid, PAID);
  assert.equal(before.ok, true, before.why);

  // THE REORG: the same heights, a branch whose block FROM + 5 carries no publication (every block from there on has another hash)
  const reorged = chainWith([]);
  assert.equal(reorged.firstHeight, chain.firstHeight);
  assert.equal(reorged.blocks.length, chain.blocks.length);
  assert.notEqual(toHex(reorged.blocks[5].header), toHex(chain.blocks[5].header), 'the branch differs');
  view = reorged;
  const fresh = new Roster(new Round(openStore(), () => NOW, { plugins: HOSTED }), { chainFor: () => reorged, randomnessFor: ({ contract }) => beaconIn(reorged, contract) });
  assert.equal(fresh.publishedBelowBeacon(rid, PAID).ok, false, 'a seat that first asks on the new branch finds no publication');
  const after = roster.publishedBelowBeacon(rid, PAID);
  assert.equal(after.ok, false, 'the seat that asked before the reorg still answers the old branch\'s "published below its beacon" for a publication the chain no longer holds - its served merge credits the round, the page and the other seats do not');
});
