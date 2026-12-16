// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4784, spec ruling on #4896 (comment 14799): a round is LAPSED at a seat when its entry closed at least 3 days AND at least 432 blocks
// ago, and the seat holds for it no seating certificate, no verified lock, no settlement and no signed result. A lapsed round is out of the
// start's walk (its close logic is not run again at each start); its rows are kept. A round with a lock is never lapsed. A lapsed round that
// later gets a certificate, a lock or a result leaves LAPSED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore, CLOSED, adoptIdentity } from '../src/store.js';
import { serve } from '../src/server.js';
import { Round } from '../src/round.js';
import { encodeRoundContract, encodeEntryContract, decodeRoundContract, decodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { LEGACY_GAME_FACTS } from '../../arena-protocol/src/legacy-game-facts.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';

const DAY = 86400000;
const TABLE_GAME_ID = Object.keys(LEGACY_GAME_FACTS).find((id) => LEGACY_GAME_FACTS[id].seatsPerTable);   // a game seated per table
const b32 = (n) => new Uint8Array(32).fill(n);
const secret = schnorr.utils.randomSecretKey();
const self = schnorr.getPublicKey(secret);
const other = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
const contractClosingAt = (entryCloseMs, extra = {}) => {
  const shift = BigInt(entryCloseMs) - 2000n;
  return encodeRoundContract({
    networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 2, settlementSlots: 2, gameId: b32(0x32), simCoreHash: b32(0x33),
    startTimeMs: 60500n + shift, entryCloseMs: 2000n + shift, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
    federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n + shift, randomnessRule: 'bitcoin-block-hash',
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 9000, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [self, other], ...extra,
  });
};
const ridOf = (n) => b32(0x40 + n), eidOf = (n) => b32(0x80 + n);
// a closed round of this node's, one entry held and no result of it: its run is short of final, so the start's walk would run its close again
const putRound = (db, n, entryCloseMs, extra = {}) => {
  const rid = ridOf(n), eid = eidOf(n);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)')
    .run(rid, contractClosingAt(entryCloseMs, extra), CLOSED, entryCloseMs - 60000, entryCloseMs + 600000);
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract({
    roundId: rid, playerPubkey: b32(5), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  }), entryCloseMs - 30000);
  for (const k of [self, other]) db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, k);
};
const putLock = (db, n) => db.prepare('INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, ?)')
  .run(eidOf(n), ridOf(n), `${'ab'.repeat(32)}:${n}`, '{}', 'c'.repeat(64), 1);
// the start's walk is done once its line is logged; its mark then names what it picked and what it found lapsed
const walkDone = (t) => {
  const seen = { lines: 0 };
  const log = console.log;
  t.mock.method(console, 'log', (...a) => { if (/\[close\] the start's walk read \d+ closed round/.test(String(a[0]))) seen.lines++; else log(...a); });
  return seen;
};
const until = async (ok) => { for (const stop = Date.now() + 15000; Date.now() < stop && !ok(); await new Promise((r) => setTimeout(r, 50))) { /* the walk runs */ } };

test('#4784 / #4896 a never-seated, lockless round 3 days and 432 blocks past its entry close is lapsed: out of the start walk, rows kept', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  db.exec('CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role))');
  const now = Date.now();
  // the chain: tip 1000, and the block 432 below it has a median time 3.5 days ago (432 blocks have come since then)
  const chain = { chainTip: async () => 1000, blockTimeAt: async (h) => (h === 568 ? now - 3.5 * DAY : now - (1000 - h) * 600000) };
  putRound(db, 1, now - 4 * DAY);                                  // lapsed
  putRound(db, 2, now - 4 * DAY); putLock(db, 2);                  // a verified lock: never lapsed (refund path)
  putRound(db, 3, now - 4 * DAY);                                  // a seating certificate held
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(3), 'game', new Uint8Array([1]));
  putRound(db, 4, now - 2 * DAY);                                  // entry closed 2 days ago: not yet
  putRound(db, 5, now - 3.2 * DAY);                                // 3 days ago, but fewer than 432 blocks since (the chain's median time)
  putRound(db, 6, now - 4 * DAY);                                  // a settlement of its locks
  db.prepare('INSERT INTO lock_settlements (round_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(ridOf(6), 'ef'.repeat(32), new Uint8Array(1), new Uint8Array(1), 'ACCEPTED', 'test', 1);
  putRound(db, 7, now - 4 * DAY);                                  // a signed result
  db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .run(ridOf(7), eidOf(7), other, b32(0x99), new Uint8Array(1), 1);
  const seen = walkDone(t);
  const a = await serve(db, { plugins: [], port: 0, seatingOn: true, ...chain });
  let mark;
  try {
    await until(() => seen.lines >= 1 && a.round.startMark('close-resume'));
    mark = a.round.startMark('close-resume');
    assert.ok(mark, 'the start kept no mark of its walk');
  } finally { await a.close(); }
  const picked = new Set(mark.picked);
  assert.equal(picked.has(toHex(ridOf(1))), false, 'the lapsed round was walked again: its close logic ran at the start');
  for (const n of [2, 3, 4, 5, 6, 7]) assert.ok(picked.has(toHex(ridOf(n))), `round ${n} is not lapsed and was not picked`);
  assert.deepEqual(mark.lapsed, [toHex(ridOf(1))]);
  assert.ok(db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(ridOf(1)) && db.prepare('SELECT 1 FROM entries WHERE entry_id = ?').get(eidOf(1)),
    'a lapsed round\'s rows are kept');

  // the next start: still lapsed, still not walked
  const b = await serve(db, { plugins: [], port: 0, seatingOn: true, ...chain });
  try { await until(() => seen.lines >= 2); } finally { await b.close(); }
  const again = db.prepare("SELECT value FROM start_marks WHERE name = 'close-resume'").get();
  const m2 = JSON.parse(again.value);
  assert.equal(m2.picked.includes(toHex(ridOf(1))), false);
  assert.deepEqual(m2.lapsed, [toHex(ridOf(1))]);

  // LATE NEWS: a lock of the lapsed round comes in - it leaves LAPSED and the next start walks it on its path
  putLock(db, 1);
  const c = await serve(db, { plugins: [], port: 0, seatingOn: true, ...chain });
  try { await until(() => seen.lines >= 3); } finally { await c.close(); }
  const m3 = JSON.parse(db.prepare("SELECT value FROM start_marks WHERE name = 'close-resume'").get().value);
  db.close();
  assert.ok(m3.picked.includes(toHex(ridOf(1))), 'a lapsed round that got a lock was not walked again');
  assert.deepEqual(m3.lapsed, []);
});

// the walk of one start over `db`, with the chain of the test above: its kept mark
const DAY_CHAIN = (now) => ({ chainTip: async () => 1000, blockTimeAt: async (h) => (h === 568 ? now - 3.5 * DAY : now - (1000 - h) * 600000) });
const walkOnce = async (t, db, now, seatingOn = true) => {
  const seen = walkDone(t);
  const a = await serve(db, { plugins: [], port: 0, seatingOn, ...DAY_CHAIN(now) });
  try { await until(() => seen.lines >= 1 && a.round.startMark('close-resume')); } finally { await a.close(); }
  const mark = a.round.startMark('close-resume');
  assert.ok(mark, 'the start kept no mark of its walk');
  return mark;
};
const certsTables = (db) => db.exec(`CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role));
  CREATE TABLE IF NOT EXISTS seat_reseats (round_id BLOB NOT NULL, role TEXT NOT NULL, anchor TEXT NOT NULL, idx INTEGER NOT NULL, PRIMARY KEY (round_id, role))`);

// A LATER ROUND OF A TABLE IS SEATED BY ITS TABLE (known-game.js tableAnchorOf): its certificate is kept under the table's round 0, or under the
// check-in that seated the table again (seat_reseats), never under its own id - such a round holds a certificate and does not lapse
test('#4784 a later table round whose certificate is kept under its table anchor, or a check-in of its table, is picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  const series = b32(0x77);
  const table = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID), seriesId: series };
  const anchor = tableAnchorOf({ ...table, roundIndex: 1 }).anchorId;
  putRound(db, 1, now - 4 * DAY, { ...table, roundIndex: 1 });     // seated by round 0's certificate
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(anchor, 'settlement', new Uint8Array([1]));
  const series2 = b32(0x78), anchor2 = tableAnchorOf({ ...table, seriesId: series2, roundIndex: 1 }).anchorId;
  putRound(db, 2, now - 4 * DAY, { ...table, seriesId: series2, roundIndex: 9 });   // seated by the table's check-in at round 5
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(b32(0x79), 'settlement', new Uint8Array([1]));
  db.prepare('INSERT INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)').run(b32(0x79), 'settlement', toHex(anchor2), 5);
  putRound(db, 3, now - 4 * DAY, { ...table, seriesId: b32(0x7a), roundIndex: 2 });   // a table this seat holds nothing of: lapsed
  const mark = await walkOnce(t, db, now);
  db.close();
  assert.deepEqual({ picked: [...mark.picked].sort(), lapsed: mark.lapsed },
    { picked: [toHex(ridOf(1)), toHex(ridOf(2))].sort(), lapsed: [toHex(ridOf(3))] });
});

// A SETTLEMENT OF ANY KIND STOPS A LAPSE: a federation's part (fed_lock_settlements) and a late lock's (late_lock_settlements) as lock_settlements
test('#4784 a round with a fed_lock_settlements row (SUBMITTING) is picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 1, now - 4 * DAY);
  db.prepare('INSERT INTO fed_lock_settlements (round_id, federation_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ridOf(1), toHex(TEST_FEDERATION_ID), 'ef'.repeat(32), new Uint8Array(1), new Uint8Array(1), 'SUBMITTING', 'test', 1);
  const mark = await walkOnce(t, db, now);
  db.close();
  assert.deepEqual({ picked: mark.picked, lapsed: mark.lapsed }, { picked: [toHex(ridOf(1))], lapsed: [] });
});

test('#4784 a round with a late_lock_settlements row is picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 1, now - 4 * DAY);
  db.prepare('INSERT INTO late_lock_settlements (round_id, entry_id, txid, message, signature, state, why, made_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ridOf(1), eidOf(1), 'ef'.repeat(32), new Uint8Array(1), new Uint8Array(1), 'SUBMITTING', 'test', 1);
  const mark = await walkOnce(t, db, now);
  db.close();
  assert.deepEqual({ picked: mark.picked, lapsed: mark.lapsed }, { picked: [toHex(ridOf(1))], lapsed: [] });
});

// A SEAT THAT RUNS NO SEATING CANNOT TELL WHETHER A ROUND WAS SEATED (its seat_certs table, made empty by presence-book.js, says nothing): it lapses nothing
test('#4784 with seating off, a never-seated lockless round is picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  const now = Date.now();
  putRound(db, 1, now - 4 * DAY);
  const mark = await walkOnce(t, db, now, false);
  db.close();
  assert.deepEqual({ picked: mark.picked, lapsed: mark.lapsed }, { picked: [toHex(ridOf(1))], lapsed: [] });
});

// A GATHERED CERTIFICATE SEATS AS THE AGENT'S OWN (presence-book.js takeCert keeps a verified peer certificate in presence_certs only, and heldCert
// reads either store): a round whose only certificate is gathered - under its id, its table's anchor or a check-in of its table - is not lapsed
test('#4784 a round whose only certificate is a verified one in presence_certs is picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  db.exec('CREATE TABLE IF NOT EXISTS presence_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, close_ms INTEGER NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role))');
  const gather = (rid) => db.prepare('INSERT INTO presence_certs (round_id, role, close_ms, cert) VALUES (?, ?, ?, ?)').run(rid, 'settlement', 1, new Uint8Array([1]));
  const now = Date.now();
  putRound(db, 1, now - 4 * DAY); gather(ridOf(1));                // under its own id
  const table = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID) };
  putRound(db, 2, now - 4 * DAY, { ...table, seriesId: b32(0x77), roundIndex: 3 });   // under its table's anchor
  gather(tableAnchorOf({ ...table, seriesId: b32(0x77), roundIndex: 3 }).anchorId);
  putRound(db, 3, now - 4 * DAY, { ...table, seriesId: b32(0x78), roundIndex: 9 });   // under its table's check-in at round 5 (a round still open here)
  putRound(db, 4, now - 2 * DAY, { ...table, seriesId: b32(0x78), roundIndex: 5 }); gather(ridOf(4));
  putRound(db, 5, now - 4 * DAY, { ...table, seriesId: b32(0x78), roundIndex: 4 });   // before that check-in, nothing gathered at or below it: lapsed
  const mark = await walkOnce(t, db, now);
  db.close();
  assert.deepEqual({ picked: [...mark.picked].sort(), lapsed: mark.lapsed },
    { picked: [1, 2, 3, 4].map((n) => toHex(ridOf(n))).sort(), lapsed: [toHex(ridOf(5))] });
});

// A CHECK-IN'S CERTIFICATE KEPT WITHOUT ITS RESEAT ROW (seating-agent.js backfillReseats restores the row at the agent's first tick, after the
// start's walk began): the walk decides a later round of that table only once the backfill has run, so the check-in still seats it
test('#4784 a table whose round 5 certificate has no seat_reseats row: its round 9 is picked at the start, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  const table = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID), seriesId: b32(0x77) };
  putRound(db, 5, now - 5 * DAY, { ...table, roundIndex: 5 });     // the check-in: its certificate held, its reseat row not
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(5), 'settlement', new Uint8Array([1]));
  putRound(db, 9, now - 4 * DAY, { ...table, roundIndex: 9 });     // seated by the check-in at round 5
  const mark = await walkOnce(t, db, now);
  db.close();
  assert.deepEqual({ picked: [...mark.picked].sort(), lapsed: mark.lapsed }, { picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

// THE BACKFILL FAILS CLOSED (kanban #4784): a check-in's reseat row that cannot be written (a busy or full database, a constraint) leaves the
// index empty - the walk cannot tell its table's later rounds seated, so it keeps them this start instead of lapsing them
test('#4784 a table whose round 5 reseat row cannot be written at the backfill: its round 9 is picked at the start, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  const table = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID), seriesId: b32(0x77) };
  putRound(db, 5, now - 5 * DAY, { ...table, roundIndex: 5 });
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(5), 'settlement', new Uint8Array([1]));
  putRound(db, 9, now - 4 * DAY, { ...table, roundIndex: 9 });
  db.exec("CREATE TRIGGER reseat_fails BEFORE INSERT ON seat_reseats BEGIN SELECT RAISE(ABORT, 'the reseat row is not written'); END");
  const mark = await walkOnce(t, db, now);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM seat_reseats').get().n;
  db.close();
  assert.deepEqual({ rows, picked: [...mark.picked].sort(), lapsed: mark.lapsed }, { rows: 0, picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

// NOTHING WRITES AFTER close() (kanban #4784): a server closed before its first seating tick left its seating timer running, so the tick later
// wrote the reseat row, woke the walk waiting on reseatsReady, ran its close logic and kept a mark - over a newer start's mark too
const closedBeforeTick = async (db, now) => {
  const table = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID), seriesId: b32(0x77) };
  putRound(db, 5, now - 5 * DAY, { ...table, roundIndex: 5 });     // the check-in: its certificate held, its reseat row not
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(5), 'settlement', new Uint8Array([1]));
  putRound(db, 9, now - 4 * DAY, { ...table, roundIndex: 9 });     // its walk waits on the backfill
  const tick = process.env.ARENA_SEATING_TICK_MS;
  process.env.ARENA_SEATING_TICK_MS = '300';
  try {
    const a = await serve(db, { plugins: [], port: 0, seatingOn: true, ...DAY_CHAIN(now) });
    await new Promise((r) => setTimeout(r, 80));
    await a.close();
  } finally { if (tick === undefined) delete process.env.ARENA_SEATING_TICK_MS; else process.env.ARENA_SEATING_TICK_MS = tick; }
};
const written = (db) => ({ reseats: db.prepare('SELECT COUNT(*) AS n FROM seat_reseats').get().n,
  mark: (db.prepare("SELECT value FROM start_marks WHERE name = 'close-resume'").get() || {}).value || null });

test('#4784 a server closed before its first seating tick writes nothing to seat_reseats or start_marks afterwards', async () => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  await closedBeforeTick(db, Date.now());
  const atClose = written(db);
  await new Promise((r) => setTimeout(r, 900));                    // three ticks of the closed server's timer
  const after = written(db);
  db.close();
  assert.deepEqual({ atClose, after }, { atClose: { reseats: 0, mark: null }, after: { reseats: 0, mark: null } });
});

test('#4784 a closed server\'s walk never overwrites a newer start\'s mark', async () => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  await closedBeforeTick(db, now);
  const newer = { closedBefore: now, picked: ['aa'.repeat(32)], lapsed: [] };
  db.prepare("INSERT OR REPLACE INTO start_marks (name, value) VALUES ('close-resume', ?)").run(JSON.stringify(newer));
  await new Promise((r) => setTimeout(r, 900));
  const mark = JSON.parse(db.prepare("SELECT value FROM start_marks WHERE name = 'close-resume'").get().value);
  db.close();
  assert.deepEqual(mark, newer);
});

// THE WALK'S WAIT ON THE BACKFILL HOLDS UP NO OTHER ROUND, AND DECIDES ON WHAT THE SEAT HOLDS AFTER IT (kanban #4784): a later table round that
// nothing held seats waits on the seating agent's first tick. The walk leaves such a round to its end, so a round behind it is walked at once,
// and it decides that round only after the wait, by the locks, certificates and gathered check-ins the seat holds by then
const TABLE = { protocolVersion: 2, gameId: fromHex(TABLE_GAME_ID), seriesId: b32(0x77) };
const serveTicking = async (tickMs, db, opts) => {
  const tick = process.env.ARENA_SEATING_TICK_MS;
  process.env.ARENA_SEATING_TICK_MS = String(tickMs);
  try { return await serve(db, { plugins: [], port: 0, seatingOn: true, ...opts }); }
  finally { if (tick === undefined) delete process.env.ARENA_SEATING_TICK_MS; else process.env.ARENA_SEATING_TICK_MS = tick; }
};
const markOf = async (t, a) => {
  const seen = walkDone(t);
  try { await until(() => seen.lines >= 1 && a.round.startMark('close-resume')); } finally { await a.close(); }
  const mark = a.round.startMark('close-resume');
  assert.ok(mark, 'the start kept no mark of its walk');
  return mark;
};

test('#4784 a paying head-to-head round walked behind an undecided old table round is picked inside its result window (kanban #3811)', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 9, now - 4 * DAY, { ...TABLE, roundIndex: 9 });     // walked first: nothing seats it, so it waits on the backfill (5 s here)
  // closed here with no entry held, its result window ending 2.5 s from now: its close logic must run again inside it
  const paying = { minScore: 2, gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: 600, startDeadlineTicks: 300, stakeMsat: 100000n };
  const lag = Number(windowsOf(decodeRoundContract(contractClosingAt(now, paying))).finalAfterMs) - now;
  const bytes = contractClosingAt(now + 2500 - lag, paying), rid = roundId(decodeRoundContract(bytes));
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(rid, bytes, CLOSED, now - 900000, now - 600000);
  db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, self);
  const mark = await markOf(t, await serveTicking(5000, db, { plugins: [RPS], ...DAY_CHAIN(now) }));
  db.close();
  assert.deepEqual({ paying: mark.picked.includes(toHex(rid)), lapsed: mark.lapsed }, { paying: true, lapsed: [toHex(ridOf(9))] });
});

// round 9 of a table, old and seated by nothing at the walk's start; `land` writes into the store 300 ms after the walk read the chain (the lapse
// check's read), inside the walk's wait on the first seating tick (2.5 s)
const landsDuringWait = async (t, land, more = () => {}) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  db.exec('CREATE TABLE IF NOT EXISTS presence_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, close_ms INTEGER NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role))');
  const now = Date.now();
  putRound(db, 9, now - 4 * DAY, { ...TABLE, roundIndex: 9 });
  more(db, now);
  const chain = DAY_CHAIN(now);
  let armed = false;
  const blockTimeAt = async (h) => { if (h === 568 && !armed) { armed = true; setTimeout(() => land(db), 300); } return chain.blockTimeAt(h); };
  const mark = await markOf(t, await serveTicking(2500, db, { ...chain, blockTimeAt }));
  db.close();
  return { picked: [...mark.picked].sort(), lapsed: mark.lapsed };
};
const gather = (db, rid) => db.prepare('INSERT INTO presence_certs (round_id, role, close_ms, cert) VALUES (?, ?, ?, ?)').run(rid, 'settlement', 1, new Uint8Array([1]));

test('#4784 a verified lock that lands during the walk\'s wait on the backfill keeps its round: picked, not lapsed', async (t) => {
  assert.deepEqual(await landsDuringWait(t, (db) => putLock(db, 9)), { picked: [toHex(ridOf(9))], lapsed: [] });
});

test('#4784 a certificate of its own, gathered during the walk\'s wait on the backfill, keeps its round: picked, not lapsed', async (t) => {
  assert.deepEqual(await landsDuringWait(t, (db) => gather(db, ridOf(9))), { picked: [toHex(ridOf(9))], lapsed: [] });
});

test('#4784 a check-in of its table, gathered during the walk\'s wait on the backfill, keeps its round: picked, not lapsed', async (t) => {
  const checkIn = (db, now) => putRound(db, 5, now - 2 * DAY, { ...TABLE, roundIndex: 5 });   // closed 2 days ago: walked, not old
  assert.deepEqual(await landsDuringWait(t, (db) => gather(db, ridOf(5)), checkIn), { picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

// A FAILED READ IS NOT "NOTHING HELD" (kanban #4784): a read of a round's contract that fails, where the walk or the backfill asks which table
// round a certificate is on, leaves the round it could seat undecided - kept this start, never lapsed
const failOnce = (t, method, inside) => {
  const seen = { faults: 0 };
  const original = Round.prototype[method];
  t.mock.method(Round.prototype, method, function (...a) {
    if (!seen.faults && inside.every((name) => new Error().stack.includes(name))) { seen.faults++; throw new Error('a read failed'); }
    return original.apply(this, a);
  });
  return seen;
};

test('#4784 a round read that fails at the backfill of round 5\'s reseat row keeps its table\'s round 9: picked, not lapsed', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 5, now - 5 * DAY, { ...TABLE, roundIndex: 5 });
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(5), 'settlement', new Uint8Array([1]));
  putRound(db, 9, now - 4 * DAY, { ...TABLE, roundIndex: 9 });
  const seen = failOnce(t, 'get', ['reseatAt', 'backfillReseats']);
  const mark = await walkOnce(t, db, now);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM seat_reseats').get().n;
  db.close();
  assert.deepEqual({ faults: seen.faults, rows, picked: [...mark.picked].sort(), lapsed: mark.lapsed },
    { faults: 1, rows: 0, picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

test('#4784 a gathered check-in whose contract read fails after the wait keeps its table\'s round 9: picked, not lapsed', async (t) => {
  const seen = failOnce(t, 'contractOf', ['gatheredAt']);
  const checkIn = (db, now) => putRound(db, 5, now - 2 * DAY, { ...TABLE, roundIndex: 5 });
  const got = await landsDuringWait(t, (db) => gather(db, ridOf(5)), checkIn);
  assert.deepEqual({ faults: seen.faults, ...got }, { faults: 1, picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

// A HELD CONTRACT THAT DOES NOT DECODE IS NOT "NO TABLE ROUND" (kanban #4784): contractOf answers null for it without throwing, so a check-in of
// round 9's table gathered during the wait, its stored contract then unreadable, lapsed 9 (a readable one kept it, the test above). A gathered
// certificate of a round with no row here, or of a round that is no table's, still seats nothing
test('#4784 a gathered check-in whose stored contract does not decode after the wait keeps its table\'s round 9: picked, not lapsed', async (t) => {
  const checkIn = (db, now) => putRound(db, 5, now - 2 * DAY, { ...TABLE, roundIndex: 5 });
  const land = (db) => { gather(db, ridOf(5)); db.prepare("UPDATE rounds SET contract = x'00' WHERE round_id = ?").run(ridOf(5)); };
  assert.deepEqual(await landsDuringWait(t, land, checkIn), { picked: [5, 9].map((n) => toHex(ridOf(n))).sort(), lapsed: [] });
});

test('#4784 a gathered certificate of a round with no row here seats nothing: round 9 is lapsed', async (t) => {
  assert.deepEqual(await landsDuringWait(t, (db) => gather(db, ridOf(6))), { picked: [], lapsed: [toHex(ridOf(9))] });
});

test('#4784 a gathered certificate of a round that is no table\'s seats nothing: round 9 is lapsed', async (t) => {
  const plain = (db, now) => putRound(db, 5, now - 2 * DAY);
  assert.deepEqual(await landsDuringWait(t, (db) => gather(db, ridOf(5)), plain), { picked: [toHex(ridOf(5))], lapsed: [toHex(ridOf(9))] });
});

// AN ENTRY THAT CAME WHILE THE CHAIN WAS READ COUNTS (kanban #4784): its verified fee lock keeps the round, as a lock does
test('#4784 an entry imported with a verified fee lock while the walk reads the chain keeps its old round: picked, not lapsed', async () => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 1, now - 4 * DAY);
  let a = null;
  const blockTimeAt = async (h) => {
    if (h === 568) {
      await new Promise((r) => setTimeout(r, 50));
      const held = decodeEntryContract(new Uint8Array(db.prepare('SELECT contract FROM entries WHERE entry_id = ?').get(eidOf(1)).contract));
      const second = { ...held, playerPubkey: b32(87), sessionPubkey: b32(88) };
      const id = a.round.importEntry(encodeEntryContract(second), toHex(entryId(second)));
      a.round.putFeeLock({ entryId: id, roundId: ridOf(1), fields: {}, contractId: 'c'.repeat(64), outpoint: { txid: b32(77), outIdx: 1 } });
    }
    return DAY_CHAIN(now).blockTimeAt(h);
  };
  a = await serve(db, { plugins: [], port: 0, seatingOn: true, chainTip: async () => 1000, blockTimeAt });
  try {
    await until(() => a.round.startMark('close-resume'));
    const mark = a.round.startMark('close-resume');
    const entries = a.round.entriesOf(ridOf(1)).length, fees = db.prepare('SELECT COUNT(*) AS n FROM fee_locks').get().n;
    assert.deepEqual({ entries, fees, picked: mark.picked, lapsed: mark.lapsed }, { entries: 2, fees: 1, picked: [toHex(ridOf(1))], lapsed: [] });
  } finally { await a.close(); db.close(); }
});

// A RUNNING TICK STOPS AT close() (kanban #4784): a close between two pages of the first tick's replay of 1025 settlement certificates left that
// tick running - it wrote round 5's reseat row after close, and the walk then read the store for its waiting round 9
test('#4784 a server closed between two pages of its first tick\'s replay writes no reseat row and reads nothing for its walk afterwards', async (t) => {
  const db = openStore(':memory:');
  adoptIdentity(db, secret);
  certsTables(db);
  const now = Date.now();
  putRound(db, 5, now - 5 * DAY, { ...TABLE, roundIndex: 5 });
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(ridOf(5), 'settlement', new Uint8Array([1]));
  putRound(db, 9, now - 4 * DAY, { ...TABLE, roundIndex: 9 });
  const insert = db.prepare("INSERT INTO seat_certs (round_id, role, cert) VALUES (?, 'settlement', ?)");
  for (let i = 0; i < 1024; i++) { const id = Buffer.alloc(32); id.writeUInt32BE(i); insert.run(id, new Uint8Array([1])); }
  const reseats = () => db.prepare('SELECT COUNT(*) AS n FROM seat_reseats').get().n;
  let a = null, closed = null, readsAfter = 0, atClose = null;
  const get = Round.prototype.get, entriesOf = Round.prototype.entriesOf;
  t.mock.method(Round.prototype, 'get', function (...x) {
    if (!closed && new Error().stack.includes('replayOne')) closed = new Promise((r) => setImmediate(() => a.close().then(() => { atClose = reseats(); r(); })));
    return get.apply(this, x);
  });
  t.mock.method(Round.prototype, 'entriesOf', function (...x) { if (atClose !== null && new Error().stack.includes('afterBackfill')) readsAfter++; return entriesOf.apply(this, x); });
  a = await serve(db, { plugins: [], port: 0, seatingOn: true, ...DAY_CHAIN(now) });
  await until(() => closed);
  if (closed) await closed; else await a.close();
  await new Promise((r) => setTimeout(r, 300));
  const after = { reseats: reseats(), readsAfter, mark: !!a.round.startMark('close-resume') };
  db.close();
  assert.deepEqual({ replayed: !!closed, atClose, ...after }, { replayed: true, atClose: 0, reseats: 0, readsAfter: 0, mark: false });
});
