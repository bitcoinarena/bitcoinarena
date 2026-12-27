// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /games' live counts: the rounds of each game live now at this seat, and the players in them.
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { test } from 'node:test';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const b32 = (n) => new Uint8Array(32).fill(n);
const contract = () => ({
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
});
const entryFor = (rid) => ({
  roundId: rid, playerPubkey: b32(5), sessionPubkey: b32(6),
  stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});
import { gameLive } from '../src/game-live.js';

// HOW MANY PLAY EACH GAME NOW: a round is live from its seating close (start - 120 s, §5A.7) to its end -
// never from its committee time, from which a series drawn 72 h ahead counted 1,266 Tick Tock rounds on testnet4
test('a round is live from start - 120 s to its end, with the players entered in it; rounds hours ahead are not live', () => {
  let now = 1000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  const at = (startMs) => ({ ...contract(), committeeTimeMs: 500n, startTimeMs: BigInt(startMs), entryCloseMs: BigInt(startMs + 45000) });
  const near = r.open(at(now + 100000));                 // starts in 100 s: seated, live
  r.open(at(now + 300000));                              // in 5 min: not yet
  r.open(at(now + 3600000 * 40));                        // a series round 40 h ahead: not live
  r.enter(entryFor(near));
  const live = gameLive(r, { nowMs: () => now });
  assert.deepEqual(live()[toHex(NEXTBLOCK_GAME_ID)], { rounds: 1, players: 1 });
  now += 200000;                                         // the first has started, the second is 100 s away: both live
  const later = gameLive(r, { nowMs: () => now });
  assert.deepEqual(later()[toHex(NEXTBLOCK_GAME_ID)], { rounds: 2, players: 1 });
});

test('a round taking entries for hours after its start is live until its entry close plus one run (2026-10-14: Tick Tock "shows no open round")', () => {
  let now = 100000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  const sixHours = 6 * 3600000;
  // started 3 h ago, entries open 6 h from its start - as testnet4's Tick Tock rounds
  r.open({ ...contract(), committeeTimeMs: 500n, startTimeMs: BigInt(now - 3 * 3600000), entryCloseMs: BigInt(now - 3 * 3600000 + sixHours) });
  const live = gameLive(r, { nowMs: () => now });
  assert.equal(live()[toHex(NEXTBLOCK_GAME_ID)].rounds, 1, 'open for entries: live');
  now += 3 * 3600000 + Math.ceil(Number(BLOCK_TICKS) * 1000 / 60) + 31000;   // past the entry close, its run and the 30 s grace
  const later = gameLive(r, { nowMs: () => now });
  assert.equal((later()[toHex(NEXTBLOCK_GAME_ID)] || { rounds: 0 }).rounds, 0, 'closed and run: not live');
});

test('a round no committee can be drawn for is not live; a no is asked again after a minute (kanban #685: "Why are no rounds open?")', () => {
  let now = 1000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  const at = (startMs, root) => ({ ...contract(), censusRoot: b32(root), committeeTimeMs: 500n, startTimeMs: BigInt(startMs), entryCloseMs: BigInt(startMs + 45000) });
  const good = r.open(at(now + 100000, 2)), dead = r.open(at(now + 100000, 3));
  r.enter(entryFor(dead));
  const drawnNow = new Set([toHex(good)]), asked = [];
  const live = gameLive(r, { nowMs: () => now, drawable: (id) => { asked.push(id); return drawnNow.has(id); } });
  assert.deepEqual(live()[toHex(NEXTBLOCK_GAME_ID)], { rounds: 1, players: 0 }, 'only the drawn round, and none of the dead one\'s players');
  drawnNow.add(toHex(dead));
  now += 20000; assert.equal(live()[toHex(NEXTBLOCK_GAME_ID)].rounds, 1, 'within the minute the no is kept');
  now += 45000; assert.deepEqual(live()[toHex(NEXTBLOCK_GAME_ID)], { rounds: 2, players: 1 }, 'asked again: drawn now');
  assert.equal(asked.filter((x) => x === toHex(good)).length, 1, 'a yes is asked once');
  const unasked = gameLive(r, { nowMs: () => now });
  assert.equal(unasked()[toHex(NEXTBLOCK_GAME_ID)].rounds, 2, 'without the check, as before');
});

// THE PLAYER COUNT READS ONLY THE ENTRIES JOINED IN THE LAST THREE HOURS (kanban #4890: it scanned every entry the seat ever took).
const join = (r, rid, joinedMs, k) => r.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(b32(k), rid, b32(k), joinedMs);

test('the players counted joined less than three hours ago, in rounds live, open and drawn - with the join index or without it', () => {
  const HOUR = 3600000, now = 100 * HOUR;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  const at = (startMs, root) => ({ ...contract(), censusRoot: b32(root), committeeTimeMs: 500n, startTimeMs: BigInt(startMs), entryCloseMs: BigInt(startMs + 6 * HOUR) });
  const long = r.open(at(now - 4 * HOUR, 2)), soon = r.open(at(now + 100000, 3)), closed = r.open(at(now - HOUR, 4));
  const undrawn = r.open(at(now - HOUR, 5)), ahead = r.open(at(now + 40 * HOUR, 6)), over = r.open(at(now - 12 * HOUR, 7));
  r.close(closed);
  join(r, long, now - 3 * HOUR, 11);       // at the edge: no longer counted
  join(r, long, now - 3 * HOUR + 1, 12);
  join(r, long, now - 1000, 13);
  join(r, long, now - 10 * HOUR, 14);
  join(r, soon, now - 10, 15);
  for (const [rid, k] of [[closed, 16], [undrawn, 17], [ahead, 18], [over, 19]]) join(r, rid, now - 10, k);
  const counted = () => gameLive(r, { nowMs: () => now, drawable: (id) => id !== toHex(undrawn) })()[toHex(NEXTBLOCK_GAME_ID)];
  assert.deepEqual(counted(), { rounds: 3, players: 3 });
  r.db.exec('DROP INDEX entries_by_joined');                 // an older store
  assert.deepEqual(counted(), { rounds: 3, players: 3 });
});

test('the player count reads entries by join time, never the whole table, before and after ANALYZE', () => {
  const r = new Round(openStore(), () => 1000000, { plugins: HOSTED });
  r.db.exec('PRAGMA foreign_keys = OFF');
  const rows = (n) => `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM s WHERE i < ${n - 1})`;
  // as a seat that has run a while: most rounds closed, many entries
  r.db.exec(`${rows(2000)} INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) SELECT cast(printf('%032d', i) AS BLOB), x'00', i < 1980, i, CASE WHEN i < 1980 THEN i END FROM s`);
  r.db.exec(`${rows(20000)} INSERT INTO entries (entry_id, round_id, contract, joined_ms) SELECT cast(printf('%032d', i) AS BLOB), cast(printf('%032d', i % 2000) AS BLOB), x'00', i FROM s`);
  const asked = [];
  gameLive({ db: { prepare: (sql) => { asked.push(sql); return r.db.prepare(sql); } } }, { nowMs: () => 1000000 })();
  const sql = asked.find((q) => /FROM entries/.test(q));
  for (const state of ['as created', 'analyzed']) {
    if (state === 'analyzed') r.db.exec('ANALYZE');
    const plan = r.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(19500).map((x) => x.detail).join(' ; ');
    assert.match(plan, /SEARCH e USING INDEX entries_by_joined \(joined_ms>\?\)/, `${state}: ${plan}`);
    assert.doesNotMatch(plan, /SCAN e\b/, `${state}: ${plan}`);
  }
});
