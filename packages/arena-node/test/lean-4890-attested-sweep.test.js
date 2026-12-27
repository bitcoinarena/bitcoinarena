// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4890: the attested sweep (server.js, every 5 s) remembered each open round's market deadline in a Map capped at 8,192, the
// oldest dropped first. A seat holds more open attested rounds than that, so every sweep walked them in the same order and found none
// remembered: each round's row read and its contract decoded again every 5 s - ~44 % of seat 2's allocations (heap sampling,
// 2026-12-13). SAFE: an answer is kept while its round is open in the sweep, and only then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { toHex } from '../../arena-protocol/src/hash.js';
import { GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { createAttestedSweep } from '../src/attested-sweep.js';
import { LiveMemo } from '../src/live-memo.js';
import { Round } from '../src/round.js';
import { REFUSAL } from '../src/settle-backoff.js';
import { openStore } from '../src/store.js';
import { timerPasses } from '../src/timer-pass.js';

test('the sweep reads each open round once, whatever their number; a round no longer open is forgotten', () => {
  const memo = new LiveMemo();
  let made = 0;
  const open = new Set(Array.from({ length: 20000 }, (_, i) => `r${i}`));
  for (let sweep = 0; sweep < 3; sweep++) { memo.keep(open); for (const k of open) memo.of(k, () => { made++; return 1; }); }
  assert.equal(made, 20000, `the rounds were read ${made} times over three sweeps`);
  open.delete('r0'); memo.keep(open);
  assert.equal(memo.size, 19999);
});

// THE SWEEP'S LIST (attested-rounds.js): the store and the sweep are the seat's own; what a settlement answers is the test's.
const id = (n, kind = 0) => { const b = new Uint8Array(32); b[0] = kind; new DataView(b.buffer).setUint32(28, n); return b; };
const attest = (round, n, body = n) => round.putOutcomeAttestation({ bodyId: id(body, 1), roundId: id(n), outcome: 0, observedAtMs: 1, bytes: new Uint8Array(9), receivedMs: 1, takenMs: 1 });
const gameOutcome = (round, n, outcome) => round.putGameOutcome({ roundId: id(n), resultId: id(n, 2), sourceRoundId: id(n, 3), outcome, result: new Uint8Array(9), sigs: [], source: new Uint8Array(9), observedMs: 1, receivedMs: 1 });
/** Counts the rows read through `db` while `on` is set. */
function countingRows(db) {
  const seen = { rows: 0, on: false }, prepare = db.prepare.bind(db), add = (n) => { if (seen.on) seen.rows += n; };
  db.prepare = (sql) => {
    const st = prepare(sql);
    return { run: (...a) => st.run(...a), get: (...a) => { const r = st.get(...a); add(r ? 1 : 0); return r; },
      all: (...a) => { const r = st.all(...a); add(r.length); return r; }, * iterate(...a) { for (const r of st.iterate(...a)) { add(1); yield r; } } };
  };
  return seen;
}
function sweepOver(db, answer) {
  const round = new Round(db), states = new Map(), asked = [], at = { ms: 1000, tip: 100 };
  round.now = () => at.ms;
  round.settlementState = (rid) => states.get(toHex(rid)) || null;
  const settle = async (rid) => { const k = toHex(rid); asked.push(k); return answer(k, states); };
  const sweep = createAttestedSweep({ roundOf: () => round, settlementsOf: () => ({ settle }), chainTip: async () => at.tip, deadlineOf: () => null,
    handOn: async () => {}, timerPass: timerPasses({ stopped: () => false }).pass, sweepMs: 1000000, noEntryWaitMs: 1800000 });
  return { round, states, asked, at, sweep };
}
const refusedForever = async () => ({ ok: false, code: REFUSAL.NOT_A_SEAT, why: 'not a seat of it' });
const accepts = async (k, states) => { states.set(k, 'ACCEPTED'); return { ok: true, state: 'ACCEPTED' }; };

test('a sweep with nothing new reads no attestation again, however many rounds wait; one with a new attestation reads that one', async () => {
  const db = openStore(':memory:'), rows = countingRows(db), { round, asked, sweep } = sweepOver(db, refusedForever);
  for (let n = 0; n < 500; n++) attest(round, n);
  await sweep.pass();
  assert.equal(asked.length, 500, 'the first sweep did not ask every round');
  rows.on = true;
  for (let i = 0; i < 3; i++) await sweep.pass();
  const quiet = rows.rows;
  attest(round, 500);
  rows.rows = 0;
  await sweep.pass();
  assert.equal(asked.at(-1), toHex(id(500)), 'the new round was not asked');
  assert.ok(quiet <= 10 && rows.rows <= 10, `three quiet sweeps read ${quiet} rows, the one after a new attestation ${rows.rows}`);
  for (let n = 501; n < 521; n++) attest(round, n);
  await sweep.pass();
  assert.equal(asked.at(-1), toHex(id(520)));
  rows.rows = 0;
  await sweep.pass();
  assert.ok(rows.rows <= 10, `the sweep after that one read ${rows.rows} rows: what was new is read again`);
});

test('an attestation that comes late is settled: beside a round that waits for ever, during a sweep, and after the sweep had ended', async () => {
  let duringSettle = null;
  const { round, states, asked, sweep } = sweepOver(openStore(':memory:'), async (k, st) => {
    if (duringSettle) { duringSettle(); duringSettle = null; }
    return k === toHex(id(5)) ? refusedForever() : accepts(k, st);
  });
  attest(round, 5); attest(round, 7);
  sweep.soon();
  duringSettle = () => attest(round, 3);
  await sweep.pass();
  assert.deepEqual(asked, [5, 7].map((n) => toHex(id(n))));
  await sweep.pass();
  assert.equal(states.get(toHex(id(3))), 'ACCEPTED', 'the attestation held during a sweep was not settled by the next');
  gameOutcome(round, 9, GAME_MARKET_REFUND); gameOutcome(round, 8, 1);
  await sweep.pass();
  assert.equal(states.get(toHex(id(8))), 'ACCEPTED', 'a market on a game with a paying result was not settled');
  assert.ok(!asked.includes(toHex(id(9))), 'a market held VOID was asked');
  sweep.stop();

  const ended = sweepOver(openStore(':memory:'), accepts);
  attest(ended.round, 1);
  ended.sweep.soon();
  await ended.sweep.pass();
  assert.equal(ended.sweep.running(), true, 'the sweep ended before it saw the round ACCEPTED');
  await ended.sweep.pass();
  assert.equal(ended.sweep.running(), false, 'the sweep runs on with no round waiting');
  attest(ended.round, 2); attest(ended.round, 1, 11);
  ended.sweep.soon();
  await ended.sweep.pass();
  assert.deepEqual(ended.asked, [1, 2].map((n) => toHex(id(n))), 'the late round was not asked, or the settled one was asked again');
  ended.sweep.stop();
});

test('a round refused for its turn is asked at that height; a round that leaves the store and comes back starts its wait anew', async () => {
  const db = openStore(':memory:'), { round, asked, at, sweep } = sweepOver(db, async (k) => (k === toHex(id(1))
    ? { ok: false, code: REFUSAL.NOT_MY_TURN, takeoverAt: 105, why: 'not its turn' } : refusedForever()));
  attest(round, 1); attest(round, 2);
  sweep.soon();
  await sweep.pass();
  at.ms += 3600000;
  await sweep.pass();
  assert.deepEqual(asked, [1, 2, 2].map((n) => toHex(id(n))), 'a round was asked before its turn, or not after its wait');
  at.tip = 105;
  await sweep.pass();
  assert.equal(asked.at(-1), toHex(id(1)));
  assert.equal(sweep.running(), true);
  db.prepare('DELETE FROM outcome_attestations WHERE round_id = ?').run(id(2));
  await sweep.pass();
  attest(round, 2);
  await sweep.pass();
  assert.deepEqual(asked.slice(4), [toHex(id(2))], 'the round that came back kept its old wait');
  sweep.stop();
});

test('the kept list is the one a whole read gives, in the same order, over random writes of two connections, prunes, changes and restarts', async () => {
  const { AttestedRounds } = await import('../src/attested-rounds.js');
  const path = join(mkdtempSync(join(tmpdir(), 'attested-rounds-')), 'node.db');
  const own = openStore(path), other = new DatabaseSync(path);
  for (const db of [own, other]) db.exec('PRAGMA synchronous = OFF; PRAGMA foreign_keys = OFF');
  const stores = [new Round(own), { db: other, putOutcomeAttestation: Round.prototype.putOutcomeAttestation, putGameOutcome: Round.prototype.putGameOutcome }];
  let seed = 7, body = 1000;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const writes = [
    (s) => attest(s, rnd(40), body++),
    (s) => gameOutcome(s, rnd(40), rnd(2) ? 1 : GAME_MARKET_REFUND),
    (s) => s.db.prepare('UPDATE game_outcomes SET outcome = CASE outcome WHEN ? THEN 1 ELSE ? END WHERE round_id = ?').run(GAME_MARKET_REFUND, GAME_MARKET_REFUND, id(rnd(40))),
    (s) => { const r = id(rnd(40)); for (const t of ['outcome_attestations', 'game_outcomes']) s.db.prepare(`DELETE FROM ${t} WHERE round_id = ?`).run(r); },
    // the highest rowid is given out again
    (s) => { s.db.exec('DELETE FROM outcome_attestations WHERE rowid = (SELECT MAX(rowid) FROM outcome_attestations)'); attest(s, rnd(40), body++); },
    (s) => { s.db.exec('BEGIN'); attest(s, rnd(40), body++); s.db.exec('ROLLBACK'); },
  ];
  let list = new AttestedRounds(own), done = new Set(), listed = 0;
  for (let step = 0; step < 2000; step++) {
    writes[rnd(writes.length)](stores[rnd(4) ? 0 : 1]);
    if (rnd(150) === 0) { list = new AttestedRounds(own); done = new Set(); }
    if (rnd(3)) continue;
    const want = own.prepare('SELECT DISTINCT round_id FROM outcome_attestations UNION SELECT DISTINCT round_id FROM game_outcomes WHERE outcome <> ?').all(GAME_MARKET_REFUND)
      .map((r) => toHex(new Uint8Array(r.round_id))).filter((k) => !done.has(k));
    assert.deepEqual(list.next().open.map(({ k }) => k), want, `another list after step ${step}`);
    listed += want.length;
    if (want.length && rnd(10) === 0) { const k = want[rnd(want.length)]; done.add(k); list.done(k); }
  }
  assert.ok(listed > 5000, `only ${listed} rounds were compared`);
  own.close(); other.close();
});

test('a list asked inside a transaction that is rolled back lists the rounds written after it', async () => {
  const { AttestedRounds } = await import('../src/attested-rounds.js');
  for (const askedBefore of [true, false]) {
    const db = openStore(':memory:'), round = new Round(db), list = new AttestedRounds(db), keys = () => list.next().open.map(({ k }) => k);
    attest(round, 1);
    if (askedBefore) assert.deepEqual(keys(), [toHex(id(1))]);
    db.exec('BEGIN');
    attest(round, 2); attest(round, 3);
    assert.deepEqual(keys(), [1, 2, 3].map((n) => toHex(id(n))));
    db.exec('ROLLBACK');
    for (const n of [4, 5]) { attest(round, n); assert.deepEqual(keys(), (n === 4 ? [1, 4] : [1, 4, 5]).map((m) => toHex(id(m)))); }
  }
});

test('a sweep that starts again reads every round, also one the triggers did not mark', async () => {
  const db = openStore(':memory:'), { round, asked, sweep } = sweepOver(db, accepts);
  sweep.soon();
  await sweep.pass();
  assert.equal(sweep.running(), false, 'the sweep runs on with no round waiting');
  db.exec('DROP TRIGGER temp.arena_attested_marks_outcome_attestations_in');
  attest(round, 1);
  await sweep.pass();
  assert.deepEqual(asked, [], 'the trigger was not the one that marks an attestation: this case proves nothing');
  sweep.soon();
  await sweep.pass();
  sweep.stop();
  assert.deepEqual(asked, [toHex(id(1))]);
});

test('a round the triggers did not mark is listed after REREAD_MS at the latest', async () => {
  const { AttestedRounds, REREAD_MS } = await import('../src/attested-rounds.js');
  const db = openStore(':memory:'), round = new Round(db);
  let ms = 0;
  const list = new AttestedRounds(db, { clock: () => ms });
  list.next();
  db.exec('DROP TRIGGER temp.arena_attested_marks_outcome_attestations_in');
  attest(round, 1);
  ms = REREAD_MS - 1;
  assert.deepEqual(list.next().open, [], 'the trigger was not the one that marks an attestation: this case proves nothing');
  ms = REREAD_MS;
  assert.deepEqual(list.next().open.map(({ k }) => k), [toHex(id(1))]);
});
