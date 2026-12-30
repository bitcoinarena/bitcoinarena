// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7861: a seat that was away while an entry's locks were handed on gets them from the round's other seats once it is back. The hand-on
// (entry-relay.js handLocks) tries for some seconds; a restart takes minutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { ENTRY_CLOSE_GRACE_MS } from '../src/round.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const until = async (ok, ms) => { const stop = Date.now() + ms; while (Date.now() < stop && !ok()) await pause(100); return ok(); };

// seven seats of a replayed game's paid round; the seats `away` hold the entry, and no lock door of theirs answers while its locks are handed on
async function missed(away, doors = ['/lock', '/fee-lock', '/order-locks'], round = {}) {
  const w = await lockRound({ n: 7, leadMs: 600000, round, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS } });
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
    const a = await lockAndPlay(w, P, { only: w.nodes.map((_, i) => i).filter((i) => !away.includes(i)), noMarks: true });
    // the hand-on ran and gave up: its asks stand still for 6 s
    for (let was = -1; refused === 0 || was !== refused;) { was = refused; await pause(6000); }
    const lacks = () => away.filter((i) => !w.nodes[i].round.stakeSeen(a.eid) || !w.nodes[i].round.feeLock(a.eid));
    assert.deepEqual(lacks(), away, 'the seats that were away missed the locks');
    // only the fee lock's hand-on missed: the stake lock is there, so what is lacking is the fee lock alone
    if (!doors.includes('/lock')) assert.deepEqual(away.filter((i) => !w.nodes[i].round.stakeLock(a.eid) || !!w.nodes[i].round.feeLock(a.eid)), [], 'the stake lock arrived, the fee lock did not');
    return { w, a, back, close, lacks, refused };
  } catch (e) { await close(); throw e; }
}
const holders = (w, eid) => w.nodes.filter((d) => d.round.stakeSeen(eid)).length;

test('#7861 three of seven seats back before the entry close get the locks they missed: seven hold them', async () => {
  const m = await missed([4, 5, 6]);
  try {
    m.back();
    await Promise.all([4, 5, 6].map((i) => m.w.nodes[i].pullOpenLocks?.()));
    await until(() => !m.lacks().length, 5000);
    console.log('  MEASURED #7861 back:', JSON.stringify({ refused: m.refused, stillLack: m.lacks(), holders: holders(m.w, m.a.eid) }));
    assert.deepEqual(m.lacks(), []);
  } finally { await m.close(); }
});

for (const protocolVersion of [38, 39]) test(`#7861 protocol ${protocolVersion}: at the round\'s close a seat asks for a missed lock before it signs; it keeps the time the threshold of seats took it`, async () => {
  const m = await missed([6], undefined, { protocolVersion });
  try {
    m.back();
    skipTo(Number(m.w.c.entryCloseMs) + Number(ENTRY_CLOSE_GRACE_MS) + 5000);
    const d = m.w.nodes[6];
    const settle = d.verifier.settleRound.bind(d.verifier);
    let atSign = null;
    d.verifier.settleRound = (rid, ...x) => { atSign = !!d.round.stakeSeen(m.a.eid); return settle(rid, ...x); };
    skipTo(Number(m.w.c.roundEndMs ?? m.w.endMs) + 1000);
    await closeRound({ nodes: [d], rid: m.w.rid }, { window: false });
    await until(() => atSign !== null, 8000);
    const seen = d.round.stakeSeen(m.a.eid);
    console.log('  MEASURED #7861 close:', JSON.stringify({ atSign, seen: !!seen, inTime: !!seen && Number(seen.seenMs) < Number(m.w.c.entryCloseMs), now: testNow() }));
    assert.equal(atSign, true, 'the seat signed the round without the lock');
    assert.ok(Number(seen.seenMs) < Number(m.w.c.entryCloseMs));
    assert.equal(d.round.entryVoid(m.a.eid)?.evidenceKind ?? null, null, 'the entry is VOID at the seat that repaired it');
  } finally { await m.close(); }
});

test('#7861 a seat that missed only the fee lock\'s hand-on gets it once it is back', async () => {
  const m = await missed([4, 5, 6], ['/fee-lock']);
  try {
    // this round mints fee locks: the stake is kept and verified, and counts only with its fee lock
    for (const i of [4, 5, 6]) assert.equal(!!m.w.nodes[i].round.stakeSeen(m.a.eid), false, `seat ${i} counts a stake with no fee lock`);
    m.back();
    await Promise.all([4, 5, 6].map((i) => m.w.nodes[i].pullOpenLocks?.()));
    await until(() => !m.lacks().length, 5000);
    console.log('  MEASURED #7861 fee only:', JSON.stringify({ refused: m.refused, stillLack: m.lacks() }));
    assert.deepEqual(m.lacks(), []);
  } finally { await m.close(); }
});

test('#7861 a round that is no longer open is not kept in the pass\'s table', async () => {
  const w = await lockRound({ n: 7, leadMs: 600000, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS } });
  try {
    const d = w.nodes[0];
    assert.equal(await d.pullOpenLocks(), d.round.openRoundIds().length, 'every open round is noted');
    assert.ok(d.round.openRoundIds().length > 0);
    d.round.openRoundIds = () => [];
    assert.equal(await d.pullOpenLocks(), 0);
  } finally { await w.close(); }
});

// what seat 6 gets for its GET /order-locks: 'dead' (no answer), '404' (the peer has none) or the peer's own answer
function peersSay() {
  const under = globalThis.fetch, say = { now: 'dead', asks: 0 };
  globalThis.fetch = (url, ...a) => {
    if (new URL(String(url && url.url ? url.url : url)).pathname !== '/order-locks') return under(url, ...a);
    say.asks++;
    if (say.now === 'dead') return Promise.reject(new Error('no answer'));
    return say.now === '404' ? Promise.resolve(new Response('none', { status: 404 })) : under(url, ...a);
  };
  say.restore = () => { globalThis.fetch = under; };
  return say;
}
// seat d's own clock set so that the round's entries close in `ms` (the fixture's close is only some seconds away)
function closesIn(d, closeMs) {
  const real = d.round.now.bind(d.round);
  let back = 0;
  d.round.now = () => { const t = real(); return typeof t === 'bigint' ? t - BigInt(back) : t - back; };
  return (ms) => { back = ms - (closeMs - Number(real())); };
}
// the /order-locks asks one look makes
const lookAsks = async (d, say) => { const was = say.asks; await d.pullOpenLocks(); return say.asks - was; };

test('#7861 a look nobody answered is made again about a minute later: the lock is held before the last minute', async () => {
  // a round that takes stakes for 200 s before its close: a look more than a minute before the close can take one (its door opens 60 s before the start, #6273)
  const m = await missed([6], undefined, { protocolVersion: 39, entryCloseMs: 200000n });
  const say = peersSay();
  try {
    m.back();
    const d = m.w.nodes[6], left = closesIn(d, Number(m.w.c.entryCloseMs));
    left(190000);
    assert.ok(await lookAsks(d, say) > 0, 'the first look asks');
    assert.ok(!d.round.stakeSeen(m.a.eid));
    say.now = 'peer';
    left(125000);   // 65 s later, long before the last minute
    await d.pullOpenLocks();
    console.log('  MEASURED #7861 asked again:', JSON.stringify({ stillLack: m.lacks() }));
    assert.deepEqual(m.lacks(), []);
  } finally { say.restore(); await m.close(); }
});

test('#7861 a look nobody answered is repeated four times, then at every look of the last minute until a peer answers', async () => {
  const m = await missed([6]);
  const say = peersSay();
  try {
    m.back();
    const d = m.w.nodes[6], left = closesIn(d, Number(m.w.c.entryCloseMs));
    const early = [];
    for (let i = 0; i < 7; i++) {
      left(600000 - i * 61000);
      early.push(await lookAsks(d, say) > 0);
      assert.equal(await lookAsks(d, say), 0, 'no ask again within the minute');
    }
    left(50000);
    const last = [await lookAsks(d, say) > 0, await lookAsks(d, say) > 0];
    say.now = '404';   // "none" is an answer
    last.push(await lookAsks(d, say) > 0, await lookAsks(d, say) > 0);
    console.log('  MEASURED #7861 nobody answers:', JSON.stringify({ early, last }));
    assert.deepEqual(early, [true, true, true, true, true, false, false]);
    assert.deepEqual(last, [true, true, true, false]);
  } finally { say.restore(); await m.close(); }
});

// seat 6 lacks the entry; its close starts while the other seats' /order-locks do not answer. The asks are answered with a failure (as their own
// time limit would end them) after the node was closed, or with the node still up
async function closeWhileAsking(shutdown) {
  const m = await missed([6]);
  const under = globalThis.fetch, realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  const held = [];
  let holding = true, wait = null, raced = false, signed = 0, gone = null;
  globalThis.fetch = (url, ...a) => (holding && new URL(String(url && url.url ? url.url : url)).pathname === '/order-locks'
    ? new Promise((_, no) => held.push(() => no(new Error('no answer'))))
    : under(url, ...a));
  // the close's wait for the pull is its 12 s timer: cleared once that wait is over
  globalThis.setTimeout = (f, ms, ...x) => { const t = realSet(f, ms, ...x); if (ms === 12000) wait = t; return t; };
  globalThis.clearTimeout = (t) => { if (t && t === wait) raced = true; return realClear(t); };
  try {
    m.back();
    const d = m.w.nodes[6];
    const settle = d.verifier.settleRound.bind(d.verifier);
    d.verifier.settleRound = (...x) => { signed++; return settle(...x); };
    skipTo(Number(m.w.c.roundEndMs ?? m.w.endMs) + 1000);
    await closeRound({ nodes: [d], rid: m.w.rid }, { window: false });
    assert.ok(await until(() => wait !== null && held.length > 0, 8000), 'the close is asking the other seats for the lock');
    assert.equal(signed, 0);
    if (shutdown) gone = d.close();
    holding = false;
    for (const end of held.splice(0)) end();
    assert.ok(await until(() => raced, 14000), 'the close\'s wait for the pull is over');
    await pause(100);
    return signed;
  } finally {
    globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear;
    await gone;
    await m.close();
  }
}

test('#7861 a seat shut down while its close asks for a missed lock signs nothing for the round', async () => {
  const signed = await closeWhileAsking(true);
  console.log('  MEASURED #7861 shut down in the close:', JSON.stringify({ signed }));
  assert.equal(signed, 0, 'the seat signed the round after it was shut down');
});

test('#7861 the same close with the seat left running goes on to sign', async () => {
  const signed = await closeWhileAsking(false);
  console.log('  MEASURED #7861 left running:', JSON.stringify({ signed }));
  assert.equal(signed, 1);
});
