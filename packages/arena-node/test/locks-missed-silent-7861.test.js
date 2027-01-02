// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7861: the pull of the locks a seat missed, with other seats that do not answer or answer late. The repair of every entry is done
// before the close signs, a second round is not held up, every seat is asked for every entry, an ask ends once its outcome is decided, and an
// entry whose lock is held gets its payout address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, openLockRound, lockAndPlay, closeRound, nameAddress } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow, clockByTurns } from './test-clock.js';
import { ENTRY_CLOSE_GRACE_MS } from '../src/round.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const until = async (ok, ms) => { const stop = Date.now() + ms; while (Date.now() < stop && !ok()) await pause(100); return ok(); };
const AWAY = 6;

// seven seats, `rounds` paid rounds of a replayed game with `entries` entries each; seat 6 misses the locks (and the addresses).
// `opts` goes to the first round
async function missed(entries, rounds = 1, opts = {}) {
  const w = await lockRound({ n: 7, leadMs: 600000, serveOpts: { entryCloseGraceMs: ENTRY_CLOSE_GRACE_MS }, ...opts });
  const real = globalThis.fetch, away = String(w.nodes[AWAY].port);
  let down = true, refused = 0;
  globalThis.fetch = (url, ...a) => {
    const u = new URL(String(url && url.url ? url.url : url));
    if (down && u.port === away && ['/lock', '/fee-lock', '/order-locks', '/payout-address'].includes(u.pathname)) { refused++; return Promise.reject(new Error('away')); }
    return real(url, ...a);
  };
  const back = () => { down = false; };
  const close = async () => { globalThis.fetch = real; await w.close(); };
  try {
    const ws = [w];
    for (let r = 1; r < rounds; r++) ws.push(await openLockRound(w, { endMs: w.endMs + 2000 }));
    skipTo(Math.max(...ws.map((x) => Number(x.c.committeeTimeMs))) + 20);
    const holders = w.nodes.map((_, i) => i).filter((i) => i !== AWAY), of = [];
    // the joins go one after the other: on a slow machine 20 of them took longer than the entry is open (a run on GitHub: 69 ms too late)
    await clockByTurns(async () => {
      for (let r = 0; r < rounds; r++) {
        const list = [];
        for (let k = 0; k < entries; k++) {
          const P = { name: `p${r}-${k}`, key: k ? new Uint8Array(32).fill(0x80 + k + 30 * r) : b32(0x61 + r), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
          list.push(await lockAndPlay(ws[r], P, { only: holders, noMarks: true }));
        }
        of.push({ w: ws[r], list });
      }
    });
    // the hand-on ran and gave up: its asks stand still for 6 s
    for (let was = -1; refused === 0 || was !== refused;) { was = refused; await pause(6000); }
    const d = w.nodes[AWAY];
    assert.deepEqual(of.flatMap((x) => x.list).filter((x) => d.round.stakeSeen(x.eid)), [], 'the seat that was away missed every lock');
    return { w, d, of, holders: holders.map((i) => w.nodes[i]), back, close };
  } catch (e) { await close(); throw e; }
}
// `how(path, port, entry)`: 'silent' (no answer until the asker gives up), 'slow' (the seat's own answer after 2.5 s), a status, or nothing
// (the seat's own answer). `gaveUp[].why`: 'TimeoutError' where the ask ran into its time limit, another name where the asker ended it before
function seats(how) {
  const under = globalThis.fetch, asks = [], gaveUp = [];
  globalThis.fetch = (url, o = {}) => {
    const u = new URL(String(url && url.url ? url.url : url));
    if (u.pathname !== '/order-locks' && u.pathname !== '/payout-address') return under(url, o);
    const ask = { path: u.pathname, port: u.port, entry: u.searchParams.get('entry') };
    asks.push(ask);
    const h = how(ask.path, ask.port, ask.entry);
    const end = (no) => { gaveUp.push({ ...ask, why: o.signal.reason?.name }); no(o.signal.reason); };
    if (h === 'silent') return new Promise((_, no) => o.signal?.addEventListener('abort', () => end(no), { once: true }));
    if (h === 'slow') return new Promise((go, no) => {
      const t = setTimeout(() => go(under(url, o)), 2500);
      o.signal?.addEventListener('abort', () => { clearTimeout(t); end(no); }, { once: true });
    });
    return h ? Promise.resolve(new Response('no', { status: h })) : under(url, o);
  };
  return { asks, gaveUp, restore: () => { globalThis.fetch = under; } };
}

test('#7861 one silent seat, 20 entries: every lock is held when the close signs, and the address with it; no ask for locks waits out the silent seat', { timeout: 150000 }, async () => {
  const m = await missed(20);
  const { d } = m, a = m.of[0].list[0];
  let s = null;
  try {
    await nameAddress(m.holders, a);
    assert.ok(!d.round.payoutAddress(a.eid), 'the seat that was away has no address yet');
    m.back();
    const dead = String(m.w.nodes[0].port);
    s = seats((path, port) => (port === dead ? 'silent' : null));
    const all = m.of[0].list.map((x) => x.eid), have = () => all.filter((e) => d.round.stakeSeen(e)).length;
    skipTo(Number(m.w.c.roundEndMs ?? m.w.endMs) + 1000);
    const settle = d.verifier.settleRound.bind(d.verifier);
    let at = null;
    d.verifier.settleRound = (...x) => { at ??= { have: have(), address: !!d.round.payoutAddress(a.eid) }; return settle(...x); };
    await closeRound({ nodes: [d], rid: m.w.rid }, { window: false });
    await until(() => at !== null, 20000);
    console.log('  MEASURED #7861 silent seat at the close:', JSON.stringify({ ...at, asksOfSilent: s.asks.filter((x) => x.port === dead).length }));
    assert.deepEqual(at, { have: 20, address: true });
    const locks = (x) => x.port === dead && x.path === '/order-locks';
    assert.equal(s.asks.filter(locks).length, 20, 'the silent seat was asked for every entry');
    assert.deepEqual([s.gaveUp.filter(locks).length, s.gaveUp.filter((x) => locks(x) && x.why === 'TimeoutError').length], [20, 0], 'enough others named the locks: every ask of the silent seat was ended before its time limit');
  } finally { s?.restore(); await m.close(); }
});

test('#7861 every seat is asked for every entry, also a silent one and one that fails; only real answers count; an address is asked only for a held lock', { timeout: 120000 }, async () => {
  const m = await missed(10);
  const { d, w } = m;
  let s = null;
  try {
    m.back();
    const [silent, down, none] = [0, 1, 2].map((i) => String(w.nodes[i].port)), unlocked = toHex(m.of[0].list[0].eid);
    s = seats((path, port, entry) => (port === silent ? 'silent' : port === down ? 503 : (port === none || (entry === unlocked && path === '/order-locks')) ? 404 : null));
    const look = { asked: 0, answered: 0 };
    await d.pullRoundLocks(w.rid, look);
    const of = (port, path = '/order-locks') => s.asks.filter((x) => x.port === port && x.path === path).length;
    const count = { asked: look.asked, answered: look.answered, silent: of(silent), down: of(down), none: of(none) };   // of the first pull
    // a lock whose check broke off on a busy machine is taken by the next pull, as a seat's own looks do
    const held = () => m.of[0].list.filter((x) => d.round.stakeSeen(x.eid)).length;
    // (a full pull took 13 s on a busy runner and four of them left two locks open: the bound is time, not a number of pulls)
    let pulls = 1;
    for (const until = Date.now() + 70000; held() < 9 && Date.now() < until; pulls++) await d.pullRoundLocks(w.rid);
    const got = { ...count, pulls, held: held(),
      addressUnlocked: s.asks.filter((x) => x.path === '/payout-address' && x.entry === unlocked).length, addressHeld: s.asks.filter((x) => x.path === '/payout-address' && x.entry !== unlocked).length };
    console.log('  MEASURED #7861 seats left out:', JSON.stringify(got));
    assert.equal(got.asked, 60, 'six other seats counted for each of ten entries');
    assert.equal(got.answered, 40, 'the silent seat and the one with a 503 did not answer; a 404 is an answer');
    assert.equal(got.silent, 10, 'the silent seat is asked for every entry');
    assert.equal(got.down, 10, 'the seat with a 503 is asked for every entry');
    assert.equal(got.none, 10, 'the seat with a 404 is asked for every entry');
    assert.equal(got.held, 9);
    assert.equal(got.addressUnlocked, 0, 'no address asked for an entry whose lock is not held');
    assert.ok(got.addressHeld >= 9, 'asked for the held ones');
  } finally { s?.restore(); await m.close(); }
});

test('#7861 two seats answer after 2.5 s for a spell of the pull: all 20 entries are repaired before the close signs', { timeout: 150000 }, async () => {
  const m = await missed(20);
  const { d } = m;
  let s = null;
  try {
    m.back();
    const slow = m.w.nodes.slice(0, 2).map((n) => String(n.port));
    let t0 = Infinity;
    s = seats((path, port) => (slow.includes(port) && Date.now() - t0 < 1000 ? 'slow' : null));
    const all = m.of[0].list.map((x) => x.eid), have = () => all.filter((e) => d.round.stakeSeen(e)).length;
    skipTo(Number(m.w.c.roundEndMs ?? m.w.endMs) + 1000);
    const settle = d.verifier.settleRound.bind(d.verifier);
    let at = null;
    d.verifier.settleRound = (...x) => { at ??= { have: have() }; return settle(...x); };
    t0 = Date.now();
    await closeRound({ nodes: [d], rid: m.w.rid }, { window: false });
    await until(() => at !== null, 20000);
    console.log('  MEASURED #7861 slow spell at the close:', JSON.stringify({ ...at, asks: s.asks.length }));
    assert.deepEqual(at, { have: 20 });
  } finally { s?.restore(); await m.close(); }
});

test('#7861 past the lock close an entry nobody holds a lock of ends its ask once the seats still out cannot make the threshold', { timeout: 120000 }, async () => {
  const m = await missed(1);
  const { d, w } = m;
  let s = null;
  try {
    m.back();
    const silent = String(w.nodes[0].port), eid = m.of[0].list[0].eid;
    s = seats((path, port) => (port === silent ? 'silent' : path === '/order-locks' ? 404 : null));
    skipTo(Number(w.c.roundEndMs ?? w.endMs) + 1000);
    const look = { asked: 0, answered: 0 }, from = Date.now();
    await d.pullRoundLocks(w.rid, look);
    const ms = Date.now() - from;
    const got = { asks: s.asks.length, asked: look.asked, silentEnded: s.gaveUp.map((x) => x.why), held: !!d.round.stakeSeen(eid) };
    console.log('  MEASURED #7861 nobody holds the lock:', JSON.stringify({ ...got, ms }));
    assert.equal(got.asks, 6, 'each other seat was asked once for the locks');
    assert.equal(got.asked, 6);
    assert.equal(got.silentEnded.length, 1);
    assert.notEqual(got.silentEnded[0], 'TimeoutError', 'the silent seat was not waited out');
    assert.ok(ms < 2000, `the ask ended early (${ms} ms)`);
    assert.equal(got.held, false, 'no lock was taken');
  } finally { s?.restore(); await m.close(); }
});

test('#7861 two rounds, the first with a silent seat: the second is looked at without waiting for the first', { timeout: 120000 }, async () => {
  const m = await missed(1, 2);
  const { d } = m;
  let s = null;
  try {
    m.back();
    // the rounds in the order the look takes them
    const order = d.round.openRoundIds().map((rid) => toHex(rid));
    const [first, second] = [...m.of].sort((x, y) => order.indexOf(toHex(x.w.rid)) - order.indexOf(toHex(y.w.rid)));
    const [a, b] = [first, second].map((x) => toHex(x.list[0].eid));
    // one seat silent and one without the lock: too few name the first round's lock to end its ask early
    const [silent, none] = [0, 1].map((i) => String(m.w.nodes[i].port));
    s = seats((path, port, entry) => (entry === a && port === silent ? 'silent' : entry === a && port === none && path === '/order-locks' ? 404 : null));
    // this seat's clock: both rounds in their last minute
    const real = d.round.now.bind(d.round), back = Math.min(...m.of.map((x) => Number(x.w.c.entryCloseMs))) - 20000 - Number(real());
    d.round.now = () => { const t = real(); return typeof t === 'bigint' ? t + BigInt(Math.floor(back)) : t + back; };
    let atSecond = null;
    const seen = setInterval(() => { if (atSecond === null && s.asks.some((x) => x.entry === b)) atSecond = s.gaveUp.length; }, 20);
    try { await Promise.all([d.pullOpenLocks(), d.pullOpenLocks()]); } finally { clearInterval(seen); }
    const got = { atSecond, firstAsks: s.asks.filter((x) => x.entry === a && x.path === '/order-locks').length, held: [first, second].map((x) => !!d.round.stakeSeen(x.list[0].eid)) };
    console.log('  MEASURED #7861 two rounds:', JSON.stringify(got));
    assert.equal(got.atSecond, 0, 'the second round was asked while the first still waited for the silent seat');
    assert.equal(got.firstAsks, 6, 'the same round is not pulled twice at once');
    assert.deepEqual(got.held, [true, true]);
  } finally { s?.restore(); await m.close(); }
});

// A ROUND WITH LATE ENTRY (it starts before its entries close), one lock paid before the start. One seat names another time than the rest, one
// after the entry's start deadline; one of the others answers 300 ms after the rest. The time of the threshold of all answers counts
for (const [when, clockAt] of [['past the lock close', (w) => Number(w.c.roundEndMs ?? w.endMs) + 1000], ['before the lock close', (w) => Number(w.c.entryCloseMs) + 5000]]) {
  test(`#7861 ${when}: one seat naming a later time does not make a repaired stake late`, { timeout: 120000 }, async () => {
    const m = await missed(1, 1, { startBeforeCloseMs: 70000, round: { protocolVersion: 39 } });
    const { d, w } = m;
    const under = globalThis.fetch;
    try {
      m.back();
      const liar = String(w.nodes[0].port), slow = String(w.nodes[1].port), lie = Number(w.c.entryCloseMs), eid = m.of[0].list[0].eid;
      globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url && url.url ? url.url : url));
        if (u.pathname !== '/order-locks') return under(url, o);
        await pause(u.port === slow ? 300 : u.port === liar ? 0 : 40);
        const r = await under(url, o);
        if (u.port !== liar || !r.ok) return r;
        const j = await r.json();
        j.stakeVerifiedMs = lie;
        if (j.fee) j.feeVerifiedMs = lie;
        return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
      };
      skipTo(clockAt(w));
      await d.pullRoundLocks(w.rid);
      const seen = d.round.stakeSeen(eid), no = d.round.entryVoid(eid);
      console.log(`  MEASURED #7861 late liar ${when}:`, JSON.stringify({ start: Number(w.c.startTimeMs), lie, seenMs: seen && Number(seen.seenMs), void: no?.evidenceKind ?? null }));
      assert.ok(seen, 'the lock was taken');
      assert.equal(no?.evidenceKind ?? null, null, 'one seat of six made a stake paid in time late');
      assert.ok(Number(seen.seenMs) < Number(w.c.startTimeMs), 'the time the other seats name');
    } finally { globalThis.fetch = under; await m.close(); }
  });
}

test('#7861 34 entries whose addresses are slow: at most 32 entries are asked for their address at once, and their locks do not wait', { timeout: 150000 }, async () => {
  const N = 34, m = await missed(N);
  const { d, w } = m;
  const under = globalThis.fetch;
  let release = null, watch = null;
  try {
    m.back();
    // every ask for an address is held until every lock is held here (or 30 s), whatever its time limit
    const gate = new Promise((go) => { release = go; });
    const open = new Map(), asked = new Set();
    let most = 0, ended = 0;
    globalThis.fetch = async (url, o = {}) => {
      const u = new URL(String(url && url.url ? url.url : url));
      if (u.pathname !== '/payout-address') return under(url, o);
      const entry = u.searchParams.get('entry');
      asked.add(entry);
      open.set(entry, (open.get(entry) || 0) + 1);
      most = Math.max(most, open.size);
      try { await gate; return new Response('no', { status: 404 }); } finally {
        ended += 1;
        if (open.get(entry) === 1) open.delete(entry); else open.set(entry, open.get(entry) - 1);
      }
    };
    const held = () => m.of[0].list.filter((x) => d.round.stakeSeen(x.eid)).length;
    skipTo(Number(w.c.roundEndMs ?? w.endMs) + 1000);
    let at = null;
    const from = Date.now();
    watch = setInterval(() => {
      if (at === null && (held() === N || Date.now() - from > 30000)) { at = -1; setTimeout(() => { at = { held: held(), open: open.size }; release(); }, 500); }
    }, 50);
    await d.pullRoundLocks(w.rid);
    const got = { at, most, asked: asked.size, ended, left: open.size };
    console.log('  MEASURED #7861 addresses asked at once:', JSON.stringify(got));
    assert.equal(at?.held, N, 'every lock is held while the addresses still wait');
    assert.equal(most, 32, 'entries asked for their address at once');
    assert.equal(asked.size, N, 'every held entry is asked for');
    assert.equal(ended, 6 * N, 'the pull waited for every ask');
  } finally { clearInterval(watch); release?.(); globalThis.fetch = under; await m.close(); }
});
