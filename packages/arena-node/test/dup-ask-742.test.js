// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DUPLICATE POSTING IS DECIDED BEFORE ITS DAY BEGINS (kanban #742, measured 2026-10-29 ~23:10Z: second-host seat 1 still held three 10-30 emergency
// postings of 158103 an hour before the day - under load its chain view was still being read, taken for "no posting", asked again only after
// 10 min). dup-ask.js: the day starting soonest first, a view still being read again in 15 s, a day within 6 h every minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextToAsk, askAgainAt, seatedSeries, WHOLE_READ_MS, DUP_SOON_ASK_MS, DUP_PENDING_ASK_MS } from '../src/dup-ask.js';
import { openStore } from '../src/store.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const H = 3600000, ASK = 600000;
const now = Date.UTC(2026, 9, 29, 23, 0);
const day30 = Date.UTC(2026, 9, 30), day31 = Date.UTC(2026, 9, 31);

test('a series never asked is due at once, and the day starting soonest goes first', () => {
  const rows = [{ k: 'b', startMs: day31 }, { k: 'a', startMs: day30 }, { k: 'c', startMs: day30 + 2 * H }];
  assert.equal(nextToAsk(rows, { asked: new Map(), now, askMs: ASK }).k, 'a');
  assert.equal(nextToAsk([], { asked: new Map(), now, askMs: ASK }), null);
});

test('a chain view still being read is asked again in 15 s, not after 10 min', () => {
  const asked = new Map([['a', { at: now - 5000, pending: true }]]);
  assert.equal(nextToAsk([{ k: 'a', startMs: day31 }], { asked, now, askMs: ASK }), null, 'not yet after 5 s');
  assert.equal(nextToAsk([{ k: 'a', startMs: day31 }], { asked, now: now - 5000 + DUP_PENDING_ASK_MS, askMs: ASK }).k, 'a', 'due after 15 s');
});

test('not found: a day within 6 h is asked again every minute, a later one after the long wait', () => {
  const asked = new Map([['soon', { at: now, pending: false }], ['late', { at: now, pending: false }]]);
  const rows = [{ k: 'soon', startMs: day30 }, { k: 'late', startMs: day31 }];
  assert.equal(nextToAsk(rows, { asked, now: now + DUP_SOON_ASK_MS - 1, askMs: ASK }), null);
  assert.equal(nextToAsk(rows, { asked, now: now + DUP_SOON_ASK_MS, askMs: ASK }).k, 'soon', '10-30 (1 h away) again after a minute');
  assert.equal(askAgainAt({ at: now, pending: false, startMs: day31, now, askMs: ASK }), now + ASK, '10-31 (25 h away) after 10 min');
});

// KANBAN #3380 (2026-11-23): the earliest emergency posting of Next Block's 11-23 named config 00..00, which no seat runs - held as the day's
// lead, it would have dropped the valid emergency grid posted after it
test('#3380 a posting this seat refuses does not take the lead: the valid later emergency grid is kept', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const rows = [{ txid: 'aa', role: 'emergency', height: 162830, refused: true }, { txid: 'bb', role: 'emergency', height: 162900 },
    { txid: 'cc', role: 'primary', height: 162671, refused: true }, { txid: 'dd', role: 'backup', height: 162688, refused: true }];
  const k = dayPostingsKept(rows);
  assert.equal(k.lead.txid, 'bb');
  assert.deepEqual([...k.keep], ['bb']);
  // nothing refused: the earliest emergency leads, as before - and the primary is kept beside it (kanban #4419)
  const before = dayPostingsKept(rows.map((r) => ({ ...r, refused: false })));
  assert.equal(before.lead.txid, 'aa');
  assert.deepEqual([...before.keep].sort(), ['aa', 'cc', 'dd']);
});

// KANBAN #4419 (2026-12-04 ~23:00Z): seat 5's RPS emergency grid (d762a733, first start 01:54Z) made every seat drop the healthy primary 74419c9d
// (08c42e06 at 164716) as 'dup' before 12-05 began: no RPS round 00:00-01:54Z. A primary is never dropped for an emergency; later emergencies still are.
test('#4419 the day\'s primary is kept beside an emergency grid; a second emergency and a second primary are still dropped', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const rows = [{ txid: '08c42e06', role: 'primary', height: 164716 }, { txid: 'd762a733', role: 'emergency', height: 164837 },
    { txid: 'e2', role: 'emergency', height: 164840 }, { txid: 'p2', role: 'primary', height: 164720 }];
  const k = dayPostingsKept(rows);
  console.log('  MEASURED #4419 dup:', JSON.stringify({ lead: k.lead.txid, keep: [...k.keep].sort() }));
  assert.ok(k.keep.has('08c42e06'), 'the healthy primary was dropped beside the emergency grid');
  assert.deepEqual([...k.keep].sort(), ['08c42e06', 'd762a733']);
});

// KANBAN #5222 (2026-12-17): Up/Down v31's emergency grid 6cc796d0 confirmed at 166720, after its beacon block 166718 - no round of it can be
// drawn - was held as the day's lead, and every seat dropped the drawable emergency grid ffa76b01 (abdfee9d at 166732, beacon 166741) beside it.
// The v30 primary ddece5d0 stayed (kanban #4419). A late posting does not lead and is dropped; the next emergency leads.
test('#5222 a posting published at or after its beacon does not take the lead: the drawable later emergency grid is kept', async () => {
  const { dayPostingsKept, dayDropWaits } = await import('../src/dup-ask.js');
  const rows = [{ txid: 'bd25c7b6', role: 'emergency', height: 166720, late: true }, { txid: 'abdfee9d', role: 'emergency', height: 166732, late: false },
    { txid: '065a4425', role: 'primary', height: 166690, late: false }];
  assert.equal(dayDropWaits(rows), false);
  const k = dayPostingsKept(rows);
  console.log('  MEASURED #5222 dup:', JSON.stringify({ lead: k.lead.txid, keep: [...k.keep].sort() }));
  assert.equal(k.lead.txid, 'abdfee9d', 'the late emergency took the lead');
  assert.deepEqual([...k.keep].sort(), ['065a4425', 'abdfee9d'], 'the late posting is not kept (dropped), the drawable one and the primary are');
  // before the fix (lateness not known): the earliest emergency led and the drawable one was dropped
  const before = dayPostingsKept(rows.map(({ late, ...r }) => r));
  assert.equal(before.lead.txid, 'bd25c7b6');
  assert.ok(!before.keep.has('abdfee9d'));
});

test('#5222 while a lead candidate\'s beacon is not named yet, nothing of its day is dropped', async () => {
  const { dayDropWaits } = await import('../src/dup-ask.js');
  assert.equal(dayDropWaits([{ txid: 'a', role: 'emergency', height: 1, late: undefined }, { txid: 'b', role: 'emergency', height: 2, late: false }]), true);
  assert.equal(dayDropWaits([{ txid: 'a', role: 'emergency', height: 1, late: true }, { txid: 'c', role: 'backup', height: 2 }]), false, 'a backup never leads');
  assert.equal(dayDropWaits([{ txid: 'a', role: 'primary', height: 1, refused: true }, { txid: 'b', role: 'primary', height: 2, late: false }]), false, 'a refused row is no posting of the day');
});

test('#7703 a second emergency grid of a day is held when the first cannot be drawn, dropped when it can, and nothing is dropped before that is known', async () => {
  const { dayPostingsKept, dayDropWaits } = await import('../src/dup-ask.js');
  const rows = (undrawn) => [{ txid: 'p', role: 'primary', height: 1, late: false }, { txid: 'e1', role: 'emergency', height: 5, late: false, undrawn }, { txid: 'e2', role: 'emergency', height: 9, late: false, undrawn: false }];
  const kept = (undrawn) => { const k = dayPostingsKept(rows(undrawn)); return [k.lead.txid, [...k.keep].sort().join()]; };
  assert.deepEqual(kept(true), ['e2', 'e1,e2,p']);
  assert.deepEqual(kept(false), ['e1', 'e1,p']);
  assert.deepEqual([null, true, false].map((u) => dayDropWaits(rows(u))), [true, false, false]);
  assert.equal(dayDropWaits(rows(null).slice(0, 2)), false, 'one emergency grid alone waits for nothing');
});

test('#7703 whether a grid can be drawn is read from its census and beacon, and not known while either is', async () => {
  const { undrawnOn } = await import('../src/dup-ask.js');
  const ask = ({ census = { ok: true }, seed = { ok: true }, game = 9, settlement = 9, thrown = null }) => undrawnOn({ censusFor: () => census, seedFor: () => seed,
    committeeFor: (rid, role) => thrown || { ok: true, drawn: new Array(role === 'game' ? game : settlement).fill({}) } }, new Uint8Array(32), {}, 5);
  assert.equal(ask({}), false);
  assert.equal(ask({ settlement: 3 }), true, 'drawn short');
  assert.equal(ask({ thrown: { ok: false, why: 'the census has no eligible node' } }), true);
  assert.equal(ask({ thrown: { ok: false, pending: true } }), null);
  assert.equal(ask({ census: { ok: false, why: 'no view' } }), null);
  assert.equal(ask({ seed: { ok: false, why: 'no beacon' } }), null);
});

test('#5222 a late posting with a seated round is still kept', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const k = dayPostingsKept([{ txid: 'a', role: 'emergency', height: 10, late: true }, { txid: 'b', role: 'emergency', height: 12, late: false }], new Set(['a']));
  assert.equal(k.lead.txid, 'b');
  assert.deepEqual([...k.keep].sort(), ['a', 'b']);
});

// THE SERIES OF THE SEATED ROUNDS (10WH): the pass read every certificate of the store each minute to learn them
const BASE = contractFor(Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1)), 0n, ['wss://r.example']);
/** A round of series `s`; a contract of no series for s = null. */
function roundOf(s, n) {
  const c = { ...BASE, entryCloseMs: BASE.entryCloseMs + BigInt(n), ...(s === null ? {} : { seriesId: new Uint8Array(32).fill(s + 1), roundIndex: n }) };
  return { id: Buffer.from(roundId(c)), bytes: Buffer.from(encodeRoundContract(c)) };
}
function seatStore() {
  const db = openStore();
  db.exec('PRAGMA foreign_keys = OFF');
  const tables = () => db.exec('CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role))');
  const putRound = (r) => db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 1, 0)').run(r.id, r.bytes);
  const dropRound = (r) => db.prepare('DELETE FROM rounds WHERE round_id = ?').run(r.id);
  const certify = (r, role = 'game') => db.prepare('INSERT OR IGNORE INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(r.id, role, Buffer.alloc(1));
  const replace = (r) => db.prepare('UPDATE seat_certs SET cert = ? WHERE round_id = ?').run(Buffer.alloc(2), r.id);
  const prune = (r, role = null) => (role ? db.prepare('DELETE FROM seat_certs WHERE round_id = ? AND role = ?').run(r.id, role) : db.prepare('DELETE FROM seat_certs WHERE round_id = ?').run(r.id));
  const swap = (r, role) => db.prepare('INSERT OR REPLACE INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(r.id, role, Buffer.alloc(3));
  return { db, tables, putRound, dropRound, certify, replace, prune, swap };
}

/** The read as the pass made it before: every certified round, each round's series read once and kept. */
function readAsBefore(db, of) {
  const out = new Set();
  for (const r of db.prepare('SELECT DISTINCT lower(hex(round_id)) AS h FROM seat_certs').all()) {
    if (!of.has(r.h)) {
      let c = null; try { const row = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(fromHex(r.h)); c = row ? decodeRoundContract(new Uint8Array(row.contract)) : null; } catch { c = null; }
      of.set(r.h, c && c.seriesId instanceof Uint8Array ? toHex(c.seriesId) : null);
    }
    const sid = of.get(r.h); if (sid) out.add(sid);
  }
  return [...out].sort();
}

test('10WH a later read looks only at the rounds whose certificates were written or deleted since', () => {
  const w = seatStore(); w.tables();
  const rounds = Array.from({ length: 300 }, (_, n) => roundOf(n % 5, n));
  for (const r of rounds) { w.putRound(r); w.certify(r); w.certify(r, 'settlement'); }
  const read = { rows: 0 }, prepare = w.db.prepare;
  w.db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM seat_certs/.test(sql)) return st;
    return { run: (...a) => st.run(...a), get: (...a) => { const r = st.get(...a); read.rows += r ? 1 : 0; return r; }, all: (...a) => { const r = st.all(...a); read.rows += r.length; return r; },
      iterate: function* (...a) { for (const r of st.iterate(...a)) { read.rows += 1; yield r; } } };
  };
  const seated = seatedSeries(w.db);
  const rows = () => { read.rows = 0; seated.read(); return read.rows; };
  assert.equal(rows(), 300, 'the first read reads every certified round');
  assert.equal(seated.series.size, 5);
  assert.equal(rows(), 0, 'nothing written since');
  w.replace(rounds[3]);
  assert.equal(rows(), 0, 'a replaced certificate changes no round');
  const next = roundOf(5, 300); w.putRound(next); w.certify(next);
  assert.equal(rows(), 1, 'one round certified since');
  assert.ok(seated.series.has(toHex(new Uint8Array(32).fill(6))));
  w.prune(next);
  assert.equal(rows(), 0);
  assert.equal(seated.series.size, 5, 'its last certificate gone, its series too');
});

test('10WH a write the triggers never saw is found within the hour', () => {
  const w = seatStore(); w.tables();
  let ms = 0;
  const seated = seatedSeries(w.db, { clock: () => ms });
  const [kept, unseen] = [roundOf(1, 0), roundOf(2, 1)];
  for (const r of [kept, unseen]) w.putRound(r);
  w.certify(kept);
  seated.read();
  const names = () => [...seated.series.keys()].sort(), sid = (s) => toHex(new Uint8Array(32).fill(s + 1));
  w.db.exec('DROP TRIGGER temp.dup_certs_written_insert; DROP TRIGGER temp.dup_certs_written_delete');
  w.certify(unseen); w.prune(kept);
  ms = WHOLE_READ_MS - 1; seated.read();
  assert.deepEqual(names(), [sid(1)]);
  ms = WHOLE_READ_MS; seated.read();
  assert.deepEqual(names(), [sid(2)]);
});

test('10WH a read inside a transaction that is rolled back leaves the later reads right, and the marks are cleared', () => {
  const sid = (s) => toHex(new Uint8Array(32).fill(s + 1)), [a, b, c] = [roundOf(1, 0), roundOf(2, 1), roundOf(3, 2)];
  const w = seatStore(); w.tables();
  for (const r of [a, b, c]) w.putRound(r);
  const seated = seatedSeries(w.db), names = () => { seated.read(); return [...seated.series.keys()].sort(); };
  w.certify(a);
  const undone = (r) => { w.db.exec('BEGIN'); w.certify(r); const seen = names(); w.db.exec('ROLLBACK'); return seen; };
  assert.deepEqual(undone(b), [sid(1), sid(2)], 'the first read of all');
  assert.deepEqual(names(), [sid(1)]);
  assert.deepEqual(undone(b), [sid(1), sid(2)], 'a later one');
  assert.deepEqual(names(), [sid(1)]);
  w.certify(c);
  assert.deepEqual(names(), [sid(1), sid(3)]);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM dup_certs_written').get().n, 0);
});

test('10WH the seated series is the set the whole read gave, through certificates written, replaced, pruned and rolled back, late rounds and restarts', () => {
  let a = 742; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n) => Math.floor(rnd() * n);
  const w = seatStore();
  const rounds = Array.from({ length: 40 }, (_, n) => roundOf(n % 13 === 12 ? null : int(12), n));
  let seated = seatedSeries(w.db), of = new Map(), sizes = new Set();
  assert.throws(() => seated.read(), /no such table/, 'no seating table yet');
  w.tables();
  for (let step = 0; step < 600; step++) {
    const undone = rnd() < 0.2;
    if (undone) w.db.exec(step % 2 ? 'BEGIN' : 'SAVEPOINT s');
    for (let n = int(4); n > 0; n--) {
      const r = rounds[int(rounds.length)], kind = int(10), role = rnd() < 0.5 ? 'game' : 'settlement';
      if (kind <= 1) w.certify(r, role);                       // its round stored or not
      else if (kind === 2) w.replace(r);
      else if (kind === 3) w.prune(r, role);
      else if (kind === 4) w.prune(r);
      else if (kind === 5) { w.prune(r); w.dropRound(r); }     // the unused-round prune
      else if (kind === 6) w.putRound(r);
      else if (kind === 7 && step % 7 === 0) w.db.exec('DELETE FROM seat_certs');
      else if (kind === 8) w.swap(r, role);
      else { w.putRound(r); w.certify(r, role); }
    }
    if (undone) w.db.exec(step % 2 ? 'ROLLBACK' : 'ROLLBACK TO s; RELEASE s');
    if (rnd() < 0.03) { seated = seatedSeries(w.db); of = new Map(); }   // a restart
    if (rnd() < 0.6) {
      seated.read();
      const got = [...seated.series.keys()].sort();
      assert.deepEqual(got, readAsBefore(w.db, of), `step ${step}`);
      sizes.add(got.length);
    }
  }
  assert.ok(sizes.size > 5, `the set went through ${[...sizes]} series`);
});
