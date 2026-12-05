// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489-q91-seat-h2h-1: ONE SEAT'S ONE HONEST-LOOKING VIEW PLUS A WITHHELD SET SIGNATURE VOIDS THE PAID H2H ROUND (fix of #3257 does not hold
// against one seat; #3347 / #3727 cover only TWO views, #3765 only a LATE view). Role (b): one seat M of 7 (threshold 5). Entry C's stake was seen
// before the close by honest seats 0-3 only (the #3257 set-up: a colluding player hands his lock to 4 seats, or a lock some seats verified late);
// A and B by every seat. #3257's fix says "an entry only some seats saw drops out alone" - true while every seat is honest (C in 4 views < 5).
// M sends ONE view {A,B,C} to every honest seat right at the close - early, no timing, nothing to slash (one view is no offence, #3727) - and
// then signs no set. C is now in 5 views: seats 0-3 (own view holds C) sign {A,B,C}, seats 4-5 (own view lacks C) sign {A,B}. 4 + 2 signatures,
// threshold 5: no certificate, every seat says VOID, the honest pair's paid round is not played. M never needed to see C's stake at all.
// Safe behaviour: the honest pair A, B (seen at every honest seat) is certified - one seat's view and its silence must not decide the round.
// RULING #4428 (comment 13078): 1.9 (protocol 33) accepted as a limit (the round VOIDs, every stake returned). From version 40 an entry a threshold
// of views names is signed by a seat that verifies its locks itself at the round's federation (LockSetBook verifyEntry), received or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { LockSetBook } from '../src/lock-set-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import * as LS from '../../arena-protocol/src/lock-set.js';

const { lockSetOf, lockSetId, lockSetViewId, lockSetSignatureId, LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } = LS;
const CLOSE = 1_900_000_000_000;
const LAT_MS = 20;
const hex = () => toHex(new Uint8Array(randomBytes(32)));
const tick = () => new Promise((ok) => setTimeout(ok, 5));
const ALL = [0, 1, 2, 3, 4, 5];

/**
 * `sends`: M's POSTs [{ at, withC, to, sig }] - one view each ({A,B,C} or {A,B}, signed at `at`) to the honest seats `to`; with `sig` a set
 * signature over that set instead (an honest but slow M). (The harness of lock-set-double-views-3727.test.js.)
 */
async function play(sends, { version = 33, seen = (i) => i < 4, verify = null } = {}) {
  const rid = new Uint8Array(randomBytes(32));
  const A = hex(), B = hex(), C = hex();
  let now = CLOSE;
  const seat = (name) => { const secret = new Uint8Array(randomBytes(32)); return { name, secret, pubkey: schnorr.getPublicKey(secret) }; };
  const honest = ALL.map((i) => seat(`s${i}`));
  const m = seat('m');
  const committee = [...honest, m].map((s) => s.pubkey);
  const contract = { entryCloseMs: BigInt(CLOSE), stakeMsat: 1000n, protocolVersion: version };
  const asked = [];
  const books = new Map();
  const wire = [];
  const deliver = () => { for (let i = 0; i < wire.length;) { if (wire[i].due <= now) { const w = wire.splice(i, 1)[0]; w.run(); } else i++; } };
  const fetchFn = (u, o = {}) => new Promise((ok, no) => {
    const host = new URL(u).host;
    if (host === 'm') { ok(o.method === 'POST' ? { ok: true, body: null } : { ok: true, text: async () => JSON.stringify({ views: [], signatures: [] }), body: null }); return; }
    const b = books.get(host);
    if (!b) { no(new Error('down')); return; }
    const body = o.method === 'POST' ? o.body : null;
    wire.push({ due: now + LAT_MS, run: () => {
      if (body !== null) { b.take(rid, JSON.parse(body)); ok({ ok: true, body: null }); return; }
      const text = JSON.stringify(b.state(rid));
      ok({ ok: true, text: async () => text, body: null });
    } });
  });
  const b = honest.map((s, i) => {
    const round = { db: new DatabaseSync(':memory:'), signerNodes: () => committee, now: () => now, pubkey: s.pubkey, identity: { secret: s.secret, pubkey: s.pubkey } };
    const peers = [...honest.map((h) => h.name), 'm'].filter((n) => n !== s.name).map((n) => `http://${n}`);
    const verifyEntry = verify ? async (r, c, e) => { asked.push({ seat: i, e }); await tick(); return verify(i, e === C ? 'C' : e); } : null;
    const bk = new LockSetBook({ round, peersOf: () => peers, roundOf: () => contract, viewOf: () => (seen(i) ? [A, B, C] : [A, B]), verifyEntry, fetchFn });
    books.set(s.name, bk);
    return bk;
  });
  const view = (entries, atMs) => {
    const set = lockSetOf({ roundId: rid, entries }), setId = lockSetId(set);
    return { key: toHex(m.pubkey), atMs, entries: set.entries.map(toHex), sig: toHex(schnorr.sign(lockSetViewId({ setId, atMs }), m.secret)) };
  };
  const setSig = (entries, atMs) => {
    const set = lockSetOf({ roundId: rid, entries }), setId = lockSetId(set);
    return { key: toHex(m.pubkey), atMs, entries: set.entries.map(toHex), sig: toHex(schnorr.sign(lockSetSignatureId({ setId, atMs }), m.secret)) };
  };
  const todo = sends.map((x) => ({ ...x, done: false }));
  for (let t = CLOSE + 10; t <= CLOSE + LOCK_SET_WINDOW_MS - 10; t += 5) {
    now = t;
    for (const x of todo) {
      if (x.done || now < x.at) continue;
      const entries = x.withC ? [A, B, C] : [A, B];
      const body = x.sig ? { signatures: [setSig(entries, x.at)] } : { views: [view(entries, x.at)] };
      for (const i of x.to) b[i].take(rid, body);
      x.done = true;
    }
    deliver();
    if ((t - CLOSE) % 100 === 0) for (const bk of b) await bk.step(rid);
    if ((t - CLOSE) % 20 === 0) await tick();
    deliver();
  }
  now = CLOSE + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + 100;
  deliver();
  const facts = b.map((bk, i) => {
    const st = bk.state(rid);
    const mine = (st.signatures || []).find((x) => x.key === toHex(honest[i].pubkey));
    return { seat: i, signed: mine ? mine.entries.length : null, signedAt: mine ? mine.atMs - CLOSE : null, certified: st.entries ? st.entries.length : null, void: st.void, evidence: bk.doubleViews(rid).length };
  });
  const played = b.filter((bk) => { const c = bk.certified(rid); return c && c.entries.includes(A) && c.entries.includes(B); }).length;
  const certifiedC = b.filter((bk) => { const c = bk.certified(rid); return c && c.entries.includes(C); }).length;
  return { facts, played, certifiedC, asked, books: b, m, committee, rid };
}


test('control: M silent (no view, no signature) - C drops out alone and the honest pair is certified (the #3257 fix)', async () => {
  const r = await play([]);
  console.log('  M SILENT:', JSON.stringify(r.facts));
  assert.ok(r.played >= 5, JSON.stringify(r.facts));
});

test('control: M sends its one view {A,B,C} and signs {A,B,C} - certified', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }, { at: CLOSE + 1500, withC: true, sig: true, to: ALL }]);
  console.log('  M VIEW + SIG:', JSON.stringify(r.facts));
  assert.ok(r.played >= 5, JSON.stringify(r.facts));
});

test('1.9 limit (ruling #4428 c): at protocol 33 the lone view still splits the set and the round is VOID - every stake returned, nothing certified', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }]);
  console.log('  v33 M ONE VIEW, NO SIG:', JSON.stringify(r.facts));
  assert.equal(r.played, 0, JSON.stringify(r.facts));
  assert.ok(r.facts.every((f) => f.void), JSON.stringify(r.facts));
});

test('version 40: the controls hold (M silent; M views and signs)', async () => {
  const v = { version: 40, verify: () => true };
  const a = await play([], v);
  assert.ok(a.played >= 5 && a.certifiedC === 0, JSON.stringify(a.facts));
  const b = await play([{ at: CLOSE + 10, withC: true, to: ALL }, { at: CLOSE + 1500, withC: true, sig: true, to: ALL }], v);
  assert.ok(b.played >= 5 && b.certifiedC >= 5, JSON.stringify(b.facts));
});

test('version 40, C\'s locks missing: no honest seat saw C, M\'s lone view names it - no seat includes C, {A,B} certified', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }], { version: 40, seen: () => false, verify: () => false });
  assert.ok(r.played >= 5 && r.certifiedC === 0, JSON.stringify(r.facts));
  assert.ok(r.facts.every((f) => f.signed === 2), JSON.stringify(r.facts));
});

test('version 40, C locked after the deadline: a seat whose federation check says late leaves C out', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }], { version: 40, verify: (i, e) => e !== 'C' });
  assert.ok(r.asked.some((x) => x.seat === 4) && r.asked.some((x) => x.seat === 5), JSON.stringify(r.asked));
  assert.ok(r.asked.every((x) => x.seat >= 4), 'a seat that saw C itself asks nothing');
  assert.equal(r.facts[4].signed, 2, JSON.stringify(r.facts));
  assert.equal(r.facts[5].signed, 2, JSON.stringify(r.facts));
});

test('version 40, a seat that cannot reach the federation in the window signs nothing; the five others certify {A,B,C}', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }], { version: 40, verify: (i) => (i === 5 ? null : true) });
  console.log('  v40 SEAT 5 BLIND:', JSON.stringify(r.facts));
  assert.equal(r.facts[5].signed, null, JSON.stringify(r.facts));
  assert.ok(r.certifiedC >= 5, JSON.stringify(r.facts));
});

test('one seat\'s ONE view {A,B,C} to every seat at the close, then no set signature: the honest pair A, B must still be certified', async () => {
  // version 40 (ruling #4428): seats 4-5 verify C's locks at the federation themselves - they exist and are in time - and sign {A,B,C}
  const r = await play([{ at: CLOSE + 10, withC: true, to: ALL }], { version: 40, verify: () => true });
  console.log('  M ONE VIEW, NO SIG:', JSON.stringify(r.facts), 'played', r.played);
  assert.ok(r.facts.every((f) => f.evidence === 0), 'one view is no slashable offence: M risks nothing');
  assert.ok(r.certifiedC >= 5 && r.facts.every((f) => f.signed === 3), JSON.stringify(r.facts));
  assert.ok(r.played >= 5, `one seat's single view plus its withheld signature split the honest seats' sets: no certificate, the honest pair's paid round is VOID: ${JSON.stringify(r.facts)}`);
});

// RULING #4431 (comment 13126, option d): the views are the time evidence; every view is relayed at once (take -> push, #3727) and an entry one
// view could tip waits LOCK_SET_VIEW_HOLD_MS after the last new view (capped at close + LOCK_SET_VIEW_HOLD_UNTIL_MS), so every honest seat counts
// the same views
test('ruling #4431: M\'s lone view sent to seats 0-3 only is relayed to 4-5 - every honest seat includes C, certified', async () => {
  const r = await play([{ at: CLOSE + 10, withC: true, to: [0, 1, 2, 3] }], { version: 40, verify: () => true });
  console.log('  v40 M VIEW TO 0-3 AT CLOSE:', JSON.stringify(r.facts));
  assert.ok(r.certifiedC >= 5 && r.facts.every((f) => f.signed === 3), JSON.stringify(r.facts));
});

test('ruling #4431 (4): M\'s lone view sent late (close + 1.9 s) to seats 0-3 only - every seat decided on the same views, the same set everywhere', async () => {
  const r = await play([{ at: CLOSE + 1900, withC: true, to: [0, 1, 2, 3] }], { version: 40, verify: () => true });
  console.log('  v40 M LATE VIEW TO 0-3:', JSON.stringify(r.facts));
  assert.ok(r.played >= 5, `the late lone view split the honest seats: ${JSON.stringify(r.facts)}`);
  assert.ok(r.facts.every((f) => f.signed === r.facts[0].signed), JSON.stringify(r.facts));
});

test('ruling #4431: C named by only 4 views (M silent) - out everywhere, no federation check asked', async () => {
  const r = await play([], { version: 40, verify: () => true });
  assert.ok(r.played >= 5 && r.certifiedC === 0, JSON.stringify(r.facts));
  assert.equal(r.asked.length, 0, JSON.stringify(r.asked));
});
