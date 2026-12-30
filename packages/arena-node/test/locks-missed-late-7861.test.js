// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7861: a lock taken from the other seats counts at the time they took it, from the first write. At protocol 39 a row written with the
// time now lies past the entry's start deadline and is marked late at once; that mark stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { ENTRY_CLOSE_GRACE_MS } from '../src/round.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const until = async (ok, ms) => { const stop = Date.now() + ms; while (Date.now() < stop && !ok()) await pause(100); return ok(); };

// seven seats of a replayed game's paid round; the seats `away` hold the entry, and no lock door of theirs answers while its locks are handed on
async function missed(away, doors = ['/lock', '/fee-lock', '/order-locks'], round = {}, port = null) {
  const w = await lockRound({ ...(port ? { port } : {}), n: 7, leadMs: 600000, round, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS } });
  const real = globalThis.fetch, ports = away.map((i) => String(w.nodes[i].port));
  let down = true, refused = 0;
  globalThis.fetch = (url, ...a) => {
    const u = new URL(String(url && url.url ? url.url : url));
    if (down && ports.includes(u.port) && doors.includes(u.pathname)) { refused++; return Promise.reject(new Error('away')); }
    return real(url, ...a);
  };
  const back = () => { down = false; };
  const close = async () => { globalThis.fetch = real; await w.close(); };
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const P = { name: 'p', key: b32(0x61), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
    const a = await lockAndPlay(w, P, { only: w.nodes.map((_, i) => i).filter((i) => !away.includes(i)), noMarks: true, feeLock: !port });
    // the hand-on ran and gave up: its asks stand still for 6 s
    for (let was = -1; refused === 0 || was !== refused;) { was = refused; await pause(6000); }
    const lacks = () => away.filter((i) => !w.nodes[i].round.stakeSeen(a.eid) || (!port && !w.nodes[i].round.feeLock(a.eid)));
    assert.deepEqual(lacks(), away, 'the seats that were away missed the locks');
    // only the fee lock's hand-on missed: the stake lock is there, so what is lacking is the fee lock alone
    if (!doors.includes('/lock')) assert.deepEqual(away.filter((i) => !w.nodes[i].round.stakeLock(a.eid) || !!w.nodes[i].round.feeLock(a.eid)), [], 'the stake lock arrived, the fee lock did not');
    return { w, a, back, close, lacks, refused };
  } catch (e) { await close(); throw e; }
}
// the time the threshold of seats (5 of 7) names: per kind the fifth earliest of the others, the later of the two
const named = (w, eid, but) => Math.max(...['stakeLock', 'feeLock'].map((k) => w.nodes.filter((_, i) => i !== but).map((n) => n.round[k](eid))
  .filter(Boolean).map((l) => Number(l.verifiedMs)).sort((x, y) => x - y)[4]));
const state = (d, eid) => { const s = d.round.stakeSeen(eid); return { seenMs: s ? Number(s.seenMs) : null, void: d.round.entryVoid(eid)?.evidenceKind ?? null }; };
// the seat's state at the moment it signs the round
async function atClose(m) {
  const d = m.w.nodes[6];
  skipTo(Number(m.w.c.roundEndMs ?? m.w.endMs) + 1000);
  const settle = d.verifier.settleRound.bind(d.verifier);
  let at = null;
  d.verifier.settleRound = (...x) => { at = state(d, m.a.eid); return settle(...x); };
  await closeRound({ nodes: [d], rid: m.w.rid }, { window: false });
  await until(() => at !== null, 14000);
  return at;
}
// the others' answers to GET /order-locks, with no time named by the seats `mute`
function silentTimes(w, mute) {
  const under = globalThis.fetch, ports = mute.map((i) => String(w.nodes[i].port));
  globalThis.fetch = async (url, ...a) => {
    const u = new URL(String(url && url.url ? url.url : url));
    const r = await under(url, ...a);
    if (u.pathname !== '/order-locks' || !ports.includes(u.port) || !r.ok) return r;
    const body = await r.json();
    delete body.stakeVerifiedMs; delete body.feeVerifiedMs;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return () => { globalThis.fetch = under; };
}

test('#7861 protocol 39: a lock repaired at the round\'s close keeps the time the seats took it, the entry is not VOID', async () => {
  const m = await missed([6], undefined, { protocolVersion: 39 });
  try {
    m.back();
    const want = named(m.w, m.a.eid, 6);
    const at = await atClose(m);
    console.log('  MEASURED #7861 late close:', JSON.stringify({ at, want, close: Number(m.w.c.entryCloseMs) }));
    assert.deepEqual(at, { seenMs: want, void: null });
  } finally { await m.close(); }
});

test('#7861 protocol 39: a look before the entry close but after the start deadline keeps the time the seats took it', async () => {
  // entries of this round stay open past its start, as a replayed game's do
  const m = await missed([6], undefined, { protocolVersion: 39, entryCloseMs: 200000n });
  try {
    m.back();
    const d = m.w.nodes[6], want = named(m.w, m.a.eid, 6);
    console.log('  MEASURED #7861 times:', JSON.stringify({ now: testNow(), start: Number(m.w.c.startTimeMs), close: Number(m.w.c.entryCloseMs) }));
    skipTo(Number(m.w.c.startTimeMs) + 25000);
    assert.ok(testNow() < Number(m.w.c.entryCloseMs), 'still before the entry close');
    await d.pullOpenLocks();
    await until(() => !m.lacks().length, 8000);
    const at = state(d, m.a.eid);
    console.log('  MEASURED #7861 late look:', JSON.stringify({ at, want, now: testNow(), start: Number(m.w.c.startTimeMs), close: Number(m.w.c.entryCloseMs) }));
    assert.deepEqual(at, { seenMs: want, void: null });
  } finally { await m.close(); }
});

test('#7861 fewer than the threshold of seats name a time: the lock is taken before the close with the time now', async () => {
  const m = await missed([6], undefined, { protocolVersion: 39 });
  let restore = () => {};
  try {
    m.back();
    restore = silentTimes(m.w, [0, 1]);   // four of the six others name a time, five are needed
    const d = m.w.nodes[6], from = testNow();
    await d.pullOpenLocks();
    await until(() => !m.lacks().length, 8000);
    const at = state(d, m.a.eid);
    console.log('  MEASURED #7861 too few:', JSON.stringify({ at, from, now: testNow() }));
    assert.ok(at.seenMs >= from && at.seenMs <= testNow(), 'the time now');
  } finally { restore(); await m.close(); }
});

// one seat's /order-locks answer to the seat that looks is changed by `lie`, another kind of seat's by `strip`
const answers = (d, change) => {
  const under = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) => {
    const u = new URL(String(url && url.url ? url.url : url)); const r = await under(url, o);
    if (u.pathname !== '/order-locks' || !r.ok) return r;
    const j = await r.json(); change(u.port, j);
    return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return () => { globalThis.fetch = under; };
};

// five seats took only the fee lock in time (no honest seat names a stake lock); one seat names a stake lock: one word, not the threshold
test('#7861 one seat naming a stake lock and five naming only the fee lock hand no stake lock past the lock close', async () => {
  const m = await missed([6], undefined, { protocolVersion: 39 });
  let undo = () => {};
  try {
    m.back();
    const honest = m.w.nodes.slice(1, 6).map((n) => String(n.port)), d = m.w.nodes[6];
    undo = answers(d, (port, j) => { if (honest.includes(port)) { j.stake = null; j.stakeVerifiedMs = null; if (j.taken) delete j.taken.stake; } });
    skipTo(Number(m.w.c.entryCloseMs) + Number(ENTRY_CLOSE_GRACE_MS) + 60000);
    await d.pullRoundLocks(m.w.rid);
    assert.equal(d.round.stakeLock(m.a.eid) ?? null, null, 'a stake lock one seat of seven names was taken past the lock close');
  } finally { undo(); await m.close(); }
});

// an entry that owes no fee lock (its federation reads no fee rule): one seat that names one anyway changes nothing, also not the stake's time
test('#7861 a fee lock named by one seat for an entry that owes none changes nothing', async () => {
  const port = lockPort(); port.fees = undefined;
  const m = await missed([6], undefined, { protocolVersion: 39 }, port);
  let undo = () => {};
  try {
    m.back();
    const liar = String(m.w.nodes[0].port), d = m.w.nodes[6];
    const latest = Math.max(...[1, 2, 3, 4, 5].map((i) => Number(m.w.nodes[i].round.stakeSeen(m.a.eid).seenMs)));
    undo = answers(d, (p, j) => { if (p === liar) { j.fee = j.stake; j.feeVerifiedMs = j.stakeVerifiedMs; } });
    skipTo(testNow() + 5000);
    await d.pullRoundLocks(m.w.rid);
    assert.ok(d.round.stakeSeen(m.a.eid), 'the stake was taken');
    assert.equal(d.round.feeLock(m.a.eid) ?? null, null, 'no fee lock');
    assert.ok(Number(d.round.stakeSeen(m.a.eid).seenMs) <= latest, 'at the time the seats name, not the time of the look');
  } finally { undo(); await m.close(); }
});
