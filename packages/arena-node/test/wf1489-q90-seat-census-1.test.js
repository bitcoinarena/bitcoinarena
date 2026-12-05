// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 seat-census-1: ONE SEAT ALONE HANDS A TABLE CHECK-IN CERTIFICATE AT A HIGHER INDEX, AND EVERY CLIENT REFUSES THE TABLE.
// On a table (tableAnchorOf), askSeating takes, of the certificates that check, the one at the HIGHEST index - and the #2595 count rule
// ("a certificate one seat alone hands does not override one more seats hand") and the #2537 superseded filter only compare seatings at
// the SAME index (#2537's runs only with no anchor at all). A seated member M of a check-in seating S signs S but withholds its signature
// from the other seats (answers sig null on /seating-batch): for a check-in, resign() returns at once (kanban #1020 "a check-in that does
// not meet leaves the table as it is"), so the honest seats never complete S and keep seating the table by its earlier seating T. M builds
// S itself from the honest members' signatures it read and its own, and serves it only on its own GET /seating door (to browsers).
// The client takes S (index j > T's index), every honest seat's /committee names T, the honest seats outnumber the one agreeing seat, and
// the round is refused - every round of the table, for every player, until a check-in completes at the seats (M withholds again).
// Safe behaviour: a certificate one seat alone hands, at an index no other seat holds, does not override the seating every other seat
// holds - the join stands on T.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, seriesRoundIdOf } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { keyFor, bondFor } from './curve.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { committeeFromChain } from '../../arena-protocol/src/client-committee.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { merkleBranchOf, blockHashOf } from '../../arena-protocol/src/chain.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';
import * as committeeModule from '../../arena-client/src/committee.js';
const { clientCommittee, clientSettlementSignerNodes, BOND_TERMS } = committeeModule;
// 2.0 keeps no seating cache between asks (1.9 does: forgetSeatings)
const forgetSeatings = () => (typeof committeeModule.forgetSeatings === 'function' ? committeeModule.forgetSeatings() : undefined);
import { pageCurve } from '../../arena-client/src/page-curve.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const COMMITTEE_TIME = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const TIP = HEIGHT + 10;
const FROM = HEIGHT - 20;
const RPS = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');   // rock-paper-scissors, seatsPerTable
const VERSION = 2;

const base = decodeRoundContract(encodeRoundContract({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: COMMITTEE_TIME + 60500n, entryCloseMs: COMMITTEE_TIME + 200000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: COMMITTEE_TIME, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
}));
const SERIES = b32(9);
const ROUND_INDEX = 6;
// round 6 of an RPS table: the table's first round (index 0) and its check-ins seat it
const tableContract = (censusRoot) => ({ ...base, gameId: RPS, protocolVersion: VERSION, seriesId: SERIES, roundIndex: ROUND_INDEX, censusRoot });

const advertFor = (n, roles) => ({
  nodePubkey: keyFor(n), operatorId: 'operator', protocolVersions: [1, VERSION], roles, hostedGames: [RPS],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2),
  settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32),
  bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (n, roles) => bondTransaction(advertFor(n, roles), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)) });
const ROLES = [['game', 'verify', 'settlement'], ['game', 'settlement'], ['game', 'settlement'], ['game', 'verify', 'settlement'], ['game', 'verify', 'settlement'], ['settlement', 'game']];
const BONDS = ROLES.map((r, i) => bondOf(i + 1, r));
const chainWith = (bonds) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  blocks[1] = { transactions: [publicationOf(base)] };
  return chainOf(blocks, FROM);
};
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const keys = (list) => list.map((k) => toHex(k)).sort();

test('wf1489 q90 seat-census-1: one seat alone handing a later check-in certificate of a table does not take the table from the seating every other seat holds', async () => {
  forgetSeatings();
  const view = chainWith(BONDS);
  const headers = view.blocks.map((b) => b.header);
  // the census root whoever opened the round computed
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, { contract: tableContract(b32(2)), bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  const contract = tableContract(census.root);
  const anchor = tableAnchorOf(contract);
  assert.ok(anchor && !anchor.first, 'a later round of a table');
  // the evidence a seat's GET /census hands: each bond proved into the block that holds it
  const block = view.blocks[0];
  const txids = block.transactions.map((raw) => parseTransaction(raw).txid);
  const entries = block.transactions.map((raw, position) => ({ transaction: toHex(raw), position, branch: merkleBranchOf(txids, position).map(toHex) }));
  const ev = { ok: true, root: toHex(census.root), censusHeight: HEIGHT, entries };
  const rid = seriesRoundIdOf(SERIES, ROUND_INDEX);
  const derived = committeeFromChain({ contract, roundId: rid, headers, firstHeight: view.firstHeight, evidence: entries,
    bond: { arbitrationKeys: BOND_TERMS.regtest.arbitrationKeys, arbitrationK: 5, bondMaturity: 100, tweakPoint: pageCurve.bondTweakPoint, combine: pageCurve.bondCombine }, verify });
  const drawnOf = (role) => (derived.ok ? derived.drawn[role] : null);
  const secretOf = new Map([1, 2, 3, 4, 5, 6].map((n) => [toHex(keyFor(n)), new Uint8Array(32).fill(n)]));
  const certFor = (roundId, role, seated) => {
    const s = { roundId, role, seated };
    return toHex(encodeSeatingCertificate({ ...s, signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating(s, (m) => schnorr.sign(m, secretOf.get(toHex(k)))) })) }));
  };
  const fetcher = async (url) => {
    const bad = url.startsWith('https://bad.example');
    if (url.endsWith('/headers')) return new Response(Buffer.concat(headers.map((h) => Buffer.from(h))), { status: 200 });
    if (url.includes('/census?')) return new Response(JSON.stringify(ev), { status: 200 });
    const role = /role=game/.test(url) ? 'game' : 'settlement';
    const drawn = drawnOf(role);
    // T: the table's first round's seating, the first two drawn - every seat holds it, and the seats seat the table by it
    const T = drawn.slice(0, 2);
    // S: check-in 4's seating - drawn[1] missed it and the reserve drawn[2] took its place; M (drawn[0]) signed it but withheld its
    // signature from the other seats, so only M holds S complete
    const S = [drawn[0], drawn[2]];
    if (url.includes('/seating?')) {
      return new Response(JSON.stringify(bad ? { cert: certFor(seriesRoundIdOf(SERIES, 4), role, S), index: 4 } : { cert: certFor(anchor.anchorId, role, T), index: 0 }), { status: 200 });
    }
    if (url.includes('/committee?')) return new Response(Buffer.concat((bad ? S : T).map((k) => Buffer.from(k))), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const nodes = ['https://bad.example', 'https://seat-a.example', 'https://seat-b.example', 'https://seat-c.example'];
  const anchorAt = { hash: blockHashOf(headers[0]), height: view.firstHeight };
  const got = await clientCommittee(toHex(rid), contract, nodes, { curve: pageCurve, fetcher, anchorAt });
  assert.equal(got.ok, true, got.why);
  console.log('  MEASURED q90 seat-census-1:', JSON.stringify({ drawn: (drawnOf('settlement') || []).map((k) => toHex(k).slice(0, 8)),
    settlement: (got.committees.settlement || []).map((k) => toHex(k).slice(0, 8)), index: got.seating && got.seating.settlement && got.seating.settlement.index,
    seats: (got.seats || []).map((s) => [s.node, s.agrees]) }));
  forgetSeatings();
  let refused = null;
  try { await clientSettlementSignerNodes(toHex(rid), contract, nodes, { curve: pageCurve, fetcher, anchorAt, nowMs: Date.now() + 1 }); } catch (e) { refused = e.message; }
  console.log('  MEASURED q90 seat-census-1 join:', refused);
  assert.deepEqual(keys(got.committees.settlement), keys(drawnOf('settlement').slice(0, 2)),
    'the client took the check-in seating one seat alone handed over the seating every other seat holds');
  assert.equal(refused, null, `one seat's lone check-in certificate refused the table's round: ${refused}`);
});
