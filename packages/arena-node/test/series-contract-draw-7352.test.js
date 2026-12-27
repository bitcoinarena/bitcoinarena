// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DRAW OF A ROUND IS ITS OWN CONTRACT'S (kanban #7352). A series round's id is H(series_id || i) and does not hash the contract, and a grid's rounds
// are opened hours after its beacon is out, so a posted copy (GET /served of one peer) can be drawn before this seat holds the round. What such a copy
// draws is kept under the copy's own bytes: the committee, the seed, the slash holds and the publication check of the held round are its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Roster } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { chainOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesRoundCheck, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { mergeServedRounds } from '../../arena-protocol/src/served-nodes.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { keyFor, bondFor } from './curve.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const GAME = b32(0x7a);
const HEIGHT = 900000, FROM = HEIGHT - 20, TIP = HEIGHT + 10;
const START = BigInt(FIRST_TIME + 40 * SPACING) * 1000n;
const NODES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const LIAR = 11;                                               // the one seat that answers GET /served with an altered copy
const BONDS = NODES.map((n) => bondTransaction({
  nodePubkey: keyFor(n), operatorId: `operator-${n}`, protocolVersions: [1, 2], roles: ['game', 'verify', 'settlement'], hostedGames: [GAME],
  endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
}, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000 }));
const chainWith = (extra) => { const blocks = []; for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? BONDS : h === FROM + 5 ? extra : [] }); return chainOf(blocks, FROM); };
const BASE = {
  protocolVersion: 2, networkId: NETWORK_ID_REGTEST, bondMinSats: 50000n, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
  gameId: GAME, simCoreHash: b32(1), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0), censusHeight: HEIGHT, censusRoot: b32(2),
  committeeTimeMs: BigInt(FIRST_TIME + 15 * SPACING) * 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 3000000n, blockTicks: 4920, exposureReference: 12451840,
  corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
  startTimeMs: START, entryCloseMs: START,
};
const roundTrip = (c) => decodeRoundContract(encodeRoundContract(c));
const census = (() => {
  const byTxid = new Map(BONDS.map((raw) => [toHex(parseTransaction(raw).txid), raw]));
  const c = deriveCensus(chainWith([]), { contract: roundTrip(BASE), bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(c.ok, true, c.why);
  return c;
})();
// THE DAY'S GRID, held by this seat and published on chain below its beacon
const TEMPLATE = { ...BASE, censusRoot: census.root, seriesGrid: true, seriesPeriodMs: 90000n, seriesCount: 960 };
const chain = chainWith([serializeSpend({ inputs: [{ txid: b32(0xee), vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(seriesId(TEMPLATE))], witnesses: [[new Uint8Array(64)]] })]);
const beaconOf = (contract, view) => { const b = beaconFromChain(contract, { headers: view.blocks.map((x) => x.header), firstHeight: view.firstHeight }); return b.ok ? { hash: b.hash, height: b.height, timeMs: b.timeMs } : null; };

const REAL = roundTrip(seriesRound(TEMPLATE, 500));            // round 500: 12.5 h into the day, not opened here yet
const RID = roundId(REAL);
function seat(view = chain) {
  const held = new Map(), assigned = [];
  const round = { contractOf: (id) => held.get(toHex(id)) || null, get: (id) => { const c = held.get(toHex(id)); return c ? { contract: encodeRoundContract(c) } : null; },
    seatDrawFree: (id, keys) => { assigned.push(keys.map(toHex)); }, recordSignerNodes: (id, keys) => { assigned.push(keys.map(toHex)); }, openCount: 1,
    db: { prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }), all: () => [] }) } };
  const roster = new Roster(round, { chainFor: () => view, randomnessFor: ({ contract }) => beaconOf(contract, view) });
  return { roster, assigned, open: (c) => held.set(toHex(roundId(c)), c) };
}
const settle = (s) => { const p = s.roster.committeeFor(RID, 'settlement'); assert.equal(p.ok, true, p.why); return p.committee.map((e) => toHex(e.pubkey)); };
const bonded = new Set(census.entries.map((e) => toHex(e.pubkey)));

test('control: the genuine round of the grid draws seven settlement seats', () => {
  assert.equal(seriesRoundCheck(REAL, [TEMPLATE]).ok, true);
  const s = seat(); s.open(REAL);
  assert.equal(settle(s).length, 7);
});

test('control: a peer\'s /served copy with the genuine contract changes nothing', () => {
  const s = seat();
  mergeServedRounds([[], [{ roundId: RID, committee: [keyFor(LIAR)], finals: [], contract: encodeRoundContract(REAL) }]], { bonded, drawn: (rid, c) => s.roster.servedDraw(rid, c) });
  s.open(REAL);
  assert.equal(settle(s).length, 7);
});

test('a posted copy with other slots, drawn before the round is opened here, does not set the committee of the round', () => {
  const other = roundTrip({ ...REAL, gameVerifySlots: 2, settlementSlots: 2 });
  assert.equal(toHex(roundId(other)), toHex(RID), 'fixture: the altered contract has the genuine round id');
  assert.equal(seriesRoundCheck(other, [TEMPLATE]).ok, false, 'fixture: the series does not derive the altered contract');
  const want = (() => { const f = seat(); f.open(REAL); return settle(f); })();
  const s = seat();
  // server.js servedRoundsBetween: this seat's own record first, then one peer's answer, drawn by roster.servedDraw (drawnOfServed)
  mergeServedRounds([[], [{ roundId: RID, committee: [keyFor(LIAR)], finals: [], contract: encodeRoundContract(other) }]], { bonded, drawn: (rid, c) => s.roster.servedDraw(rid, c) });
  assert.equal(s.roster.committeeFor(RID, 'settlement', { posted: other }).committee.length, 2, 'the copy was drawn, on its own slots');
  s.open(REAL);
  assert.deepEqual(settle(s), want);
  const a = s.roster.assignSignerNodes(RID);
  assert.equal(a.ok, true, a.why);
  assert.deepEqual(a.signerNodes.map(toHex).sort(), [...want].sort(), 'the round is seated with its own seven');
  const kept = s.roster.committees.size;
  settle(s);
  assert.equal(s.roster.committees.size, kept, 'the held round\'s draw is kept, not made again on every ask');
});

test('a free copy of a paid round whose series was never published does not make the round drawable', () => {
  const bare = chainWith([]);                                    // no publication of the series in this chain
  const s = seat(bare), free = roundTrip({ ...REAL, stakeMsat: 0n });
  assert.equal(toHex(roundId(free)), toHex(RID));
  assert.equal(s.roster.committeeFor(RID, 'settlement', { posted: free }).ok, true, 'a free round needs no publication');
  s.open(REAL);
  const p = s.roster.committeeFor(RID, 'settlement');
  assert.equal(p.ok, false, 'the paid round was drawn on the answer kept for the free copy');
  assert.match(p.why, /holds no publication of series/);
});
