// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7965: a tab closed and opened again counts its orders from 0, so the join gives the order the next free number on its own copy of the choice. The
// confirmation kept the old number: a placed order was said not placed, nothing was cancelled, and the next tap placed a second one. The page's own
// confirmation, order acts and number step over seven stand-in seats and a stand-in join.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync, verify } from 'node:crypto';
import { orderCancelId, orderPlacedSeats, ENTRY_WAIT_MS } from '../src/market.js';
import { onLockRecord, ownEntrySeated } from '../src/page-lock.js';
import { orderTold } from '../src/kept-press.js';
import { inTabs, store } from './page-join-fixture.mjs';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32), EARLIER = 'ea'.repeat(32), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { publicKey, privateKey } = generateKeyPairSync('ed25519'), PK8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
// what a join notes of the entry it made, with its own press
const makes = (press, entry, nodes = SEATS, more = {}) => Object.assign(press.made = press.made || { round: R, entries: [], nodes: [] }, { entries: [...((press.made || {}).entries || []), entry], nodes, key: PK8, index: press.orderIndex, expiryMs: Date.now() + 60000, ...more });
function page() {
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), store = new Map(), w = { cancels: [], seat: () => 202, n: 0, picks: [], list: SEATS, own: SEATS, shares: 0, cancelled: true, speed: 1 }, T0 = Date.now();
  assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date: { now: () => T0 + (Date.now() - T0) * w.speed }, Promise, setTimeout: (f, ms) => setTimeout(f, ms / w.speed), clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => null, ARENACLIENT: { confirmOrderMost: () => 51, fromHex, toHex, orderCancelId, ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: w.own.map((origin) => ({ origin })) }), ownEntrySeated: (x) => ownEntrySeated({ ...x, fetcher: async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) }) }) }, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true, entryCloseMs: Date.now() + 600000 }],
    fetch: async (u, o) => { const x = new URL(u); if (x.pathname === '/book') return { ok: true, status: 200, json: async () => (w.book ? w.book() : { positions: [{ entry: E1, shares: [typeof w.shares === 'function' ? w.shares() : w.shares, 0], cancelled: typeof w.cancelled === 'function' ? w.cancelled() : w.cancelled }] }) }; assert.equal(x.pathname, '/cancel'); const entry = x.searchParams.get('entry'), status = w.seat(x.origin); w.cancels.push({ at: x.origin, entry, good: verify(null, orderCancelId({ roundId: fromHex(R), entryId: fromHex(entry) }), publicKey, o.body) }); return { status, ok: status < 300, text: async () => (status === 404 ? 'this node holds no such entry' : w.why || '') }; } });
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = async () => JSON.parse(JSON.stringify(await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: w.Date.now() + 300000 }, { round: R, game: 'g', hosters: w.own.map((origin) => ({ origin })) })));
  w.asks = () => { const x = PAGE.indexOf("window.addEventListener('beforeunload', (e) => {"), f = new Function('window', `let h; window.addEventListener = (t, g) => { h = g; }; ${PAGE.slice(x, PAGE.indexOf('\n    });', x) + 8)} let asked = false; h({ preventDefault() { asked = true; } }); return asked;`); return f(w); };
  return w;
}

// the page's own number step in a stand-in join. Stand-ins: the kept stakes, the wallet's keys, the seats. `ends[n]` is what the n-th join does:
// 'placed' (default), 'refused' (its entry made, then refused), 'merge' (refused before any entry: money still merging in), 'never' (its entry made, no answer)
const a0 = PAGE.indexOf('const chosenNow = press.chosen, used'), LAST = 'pressed.orderIndex = player.order || 0;', SKIP = PAGE.slice(PAGE.lastIndexOf('if (!player) {', a0), PAGE.indexOf(LAST, a0) + LAST.length);
assert.ok(a0 > 0 && SKIP.length < 2500);
function withSkip(lockedNumbers, ends = []) {
  const w = page(); w.speed = 100; w.joined = []; w.asked = []; w.presses = [];
  w.ARENA_LOBBY_ACT = { join(round, { press }) {
    const end = ends[w.asked.length] || 'placed', j = w.ARENA_JOIN = press.join = { state: 'joining', round };
    w.presses.push(press); w.asked.push(press.chosen.orderIndex);
    w.numbered = new Function('press', 'pressed', 'mine', 'framedOn', 'nextFramed', 'orderKey', 'back', 'named', 'window', 'console', 'return (async () => { let player = null;' + SKIP + '})()')(press, press, () => lockedNumbers.map((order) => ({ order })), async () => false, null, async (order) => ({ order }), null, { roundIdHex: round }, w, w.console).then(() => {
      w.joined.push(press.orderIndex);
      if (end === 'merge') { setTimeout(() => { const why = '3,000 sat of your balance are still merging in'; j.state = 'refused'; j.why = press.refused = why; press.notSpendable = { said: why }; }, 100); return; }
      const entry = [E1, E2][w.n++]; makes(press, entry, w.list, { holding: end === 'never' ? 1 : 7, need: 3 });   // never: too few locks, so the look at the seats finds nothing
      if (w.lates) w.ARENA_ORDER_ACTS.late(press.made);
      if (end === 'never') return;
      setTimeout(() => { if (end === 'refused') { j.state = 'refused'; j.why = press.refused = 'the seats refused the pick'; } else { j.state = 'picked'; press.picked = { entryIdHex: entry, state: 'placed' }; } }, 100);
    }); return true; } };
  return w;
}
const going = (w) => [...(w.ARENA_ORDERS_GOING || [])].map((m) => String(m.index));
test('control: no number used before, the placed order is said placed', async () => { const w = withSkip([]); assert.equal((await w.order()).ok, true); assert.deepEqual(w.joined, [0]); });
test('a placed order is noted as read of before the game hears so, and one that is not placed is not', async () => {
  const w = withSkip([], ['placed', 'refused']), noted = []; w.ARENA_ORDER_TOLD = async (...x) => { await sleep(50); noted.push(x); };
  assert.equal((await w.order()).ok, true); assert.deepEqual(noted, [[R, E1]]); assert.equal((await w.order()).ok, false); assert.equal(noted.length, 1); });
test('another tab holds the round\'s lock: a placed order is said placed all the same, and noted as read of once the lock is free', () => inTabs(async () => {
  const w = withSkip([], ['placed']), at = PAGE.indexOf('    window.ARENA_ORDER_TOLD = async ('), noted = []; assert.ok(at > 0); let free; onLockRecord({ roundId: fromHex(R) }, () => new Promise((go) => { free = go; }));
  w.vault = () => store(); w.ARENACLIENT.orderTold = (...x) => { const told = orderTold(...x); told.then(() => noted.push(x.slice(1))); return told; }; vm.runInContext(PAGE.slice(at, PAGE.indexOf('\n', at)), w);
  const got = await Promise.race([w.order(), sleep(3000)]), before = noted.length; free(); await sleep(50); assert.deepEqual([got && got.ok, before, noted], [true, 0, [[R, E1]]]); }));
test('#7965 number 0 holds a committed lock and the counter is gone: the order placed as number 1 is said placed', async () => {
  const w = withSkip([0]), got = await w.order(); await sleep(300); assert.deepEqual(w.joined, [1], 'the skip ran');
  assert.equal(got.ok, true, 'a placed order was said not placed'); assert.equal(got.result.entry, E1); assert.equal(w.cancels.length, 0); assert.deepEqual(going(w), [], 'no key is left, old or new'); });
test('#7965 moved, and the join fails: the entry under the new number is cancelled and the next order waits for it', async () => {
  const w = withSkip([0], ['refused']); w.seat = () => 500; w.cancelled = false;
  const got = await w.order(); await sleep(300); assert.deepEqual(w.joined, [1]); assert.equal(got.ok, false);
  assert.ok(w.cancels.length > 0, 'nothing was cancelled'); assert.ok(w.cancels.every((c) => c.entry === E1 && c.good), 'the cancel is of the entry under the new number');
  assert.deepEqual(going(w), ['1'], 'the tab asks before it is closed, under the new number');
  const two = await w.order(); assert.equal(two.ok, false); assert.match(two.why, /last order was not placed/); assert.deepEqual(w.joined, [1], 'no second join'); });
test('#7965 moved, and refused before its lock: no lock holds the new number, and the next order still gets one of its own', async () => {
  const w = withSkip([0], ['refused']); assert.equal((await w.order()).ok, false); assert.deepEqual(w.joined, [1]); await sleep(300);
  assert.equal((await w.order()).ok, true); assert.deepEqual([w.asked, w.joined], [[0, 2], [1, 2]], 'two orders under one number are two entries under one key'); });
test('#7965 moved twice (0 and 1 used): the order placed as number 2 is said placed', async () => {
  const w = withSkip([0, 1]), got = await w.order(); await sleep(300); assert.deepEqual(w.joined, [2]); assert.equal(got.ok, true); assert.deepEqual(going(w), []); });
test('#7965 the retry after a merge keeps the new number', async () => {
  const w = withSkip([0], ['merge']), got = await w.order(); await sleep(300);
  assert.deepEqual(w.joined, [1, 1]); assert.deepEqual(w.asked, [0, 1], 'the retry is pressed with the new number'); assert.equal(got.ok, true); assert.deepEqual(going(w), []); });
test("#7965 #5410 an earlier order's late join under the old number is not reported as this one", async () => {
  const w = withSkip([0], ['never']); const old = { orderIndex: 0, picked: null }; setTimeout(() => { old.picked = w.ARENA_PICKED = { round: R, entryIdHex: EARLIER, orderIndex: 0, state: 'placed' }; w.ARENA_ORDER_ACTS.late(makes(old, EARLIER)); }, 5);
  const got = await w.order(); assert.deepEqual(w.joined, [1]); assert.notEqual(got.result && got.result.entry, EARLIER, "the earlier order's entry was reported as this one"); assert.equal(got.ok, false); });
test('#7965 an order without a confirmation takes the free number as before', async () => {
  const w = withSkip([0]); w.ARENA_LOBBY_ACT.join(R, { press: { chosen: { round: R, limitPrice: 50000, orderIndex: 0, gameId: 'g', confirmed: false } } }); await w.numbered; assert.deepEqual(w.joined, [1]); });

// THE PAGE'S STORAGE IS FULL (kanban #6086): the count of the orders cannot be written there, and still no two orders share a number
const full = (w) => { w.sessionStorage.setItem = () => { throw new Error('QuotaExceededError'); }; return w; };
const early = (w) => { const j = w.ARENA_LOBBY_ACT.join; w.lates = true; w.ARENA_LOBBY_ACT.join = (...x) => { if (w.no) { w.no = false; w.ARENA_JOIN_ANSWER = { code: 'busy', why: 'refused before the join' }; return false; } return j(...x); }; return w; };
test('control, storage works: order 1 placed, order 2 refused before its join: nothing is cancelled', async () => { const w = early(withSkip([])); assert.equal((await w.order()).ok, true); w.no = true; assert.equal((await w.order()).ok, false); await sleep(400); assert.equal(w.cancels.length, 0); });
test('storage full: order 1 placed, order 2 refused before its join: order 1 is not cancelled', async () => { const w = full(early(withSkip([]))); w.cancelled = false; assert.equal((await w.order()).ok, true); w.no = true; assert.equal((await w.order()).ok, false); await sleep(400); assert.deepEqual([...new Set(w.cancels.map((c) => c.entry.slice(0, 4)))], []); });
test('control, storage works: order 1 refused before its join, order 2 placed: not cancelled', async () => { const w = early(withSkip([])); w.no = true; assert.equal((await w.order()).ok, false); assert.equal((await w.order()).ok, true); await sleep(400); assert.equal(w.cancels.length, 0); });
test('storage full: order 1 refused before its join, order 2 placed: order 2 is not cancelled', async () => { const w = full(early(withSkip([]))); w.cancelled = false; w.no = true; assert.equal((await w.order()).ok, false); assert.equal((await w.order()).ok, true); await sleep(400); assert.deepEqual([...new Set(w.cancels.map((c) => c.entry.slice(0, 4)))], []); });
test('storage full: order 1 still handed on, order 2 moved to 1: the tab keeps asking for order 1', async () => { const locked = [], w = full(early(withSkip(locked))); w.ARENACLIENT.handoffRecordOf = () => ({ hosters: SEATS.map((origin, i) => ({ origin, node: 'n' + i })) }); const j = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (...x) => { const ok = j(...x); w.numbered.then(() => { w.presses.at(-1).made.holding = w.joined.at(-1) === 0 ? 3 : 7; }); return ok; }; w.speed = 1; assert.equal((await w.order()).ok, true); assert.deepEqual(going(w), ['0'], 'precondition'); locked.push(0); assert.equal((await w.order()).ok, true); assert.ok(going(w).includes('0'), 'the guard of order 1 is gone: ' + going(w));  for (const p of w.presses) if (p.made) p.made.holding = 7; });   // handed on to every seat: the page's two minutes of asking for it end here
