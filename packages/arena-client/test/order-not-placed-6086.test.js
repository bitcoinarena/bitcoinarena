// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6086, #6087 (found with the TLA+ model): the page said "not placed" when the federation had not answered after 60 s and sent no cancel - the lock taken a
// moment later, the first order traded beside the player's second one. And it said "placed" at the first seat that took the entry, before any lock. The page's own
// confirmation and order acts over seven stand-in seats and a stand-in join.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync, verify } from 'node:crypto';
import { orderCancelId, orderPlacedSeats } from '../src/market.js';
import { ownEntrySeated } from '../src/page-lock.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { publicKey, privateKey } = generateKeyPairSync('ed25519'), PK8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
function page() {
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), store = new Map(), w = { cancels: [], seat: () => 202, n: 0, picks: [], list: SEATS, own: SEATS, shares: 0, cancelled: true, speed: 1 }, T0 = Date.now();
  assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date: { now: () => T0 + (Date.now() - T0) * w.speed }, Promise, setTimeout: (f, ms) => setTimeout(f, ms / w.speed), clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => null, ARENACLIENT: { confirmOrderMost: () => 51, fromHex, toHex, orderCancelId, orderPlacedSeats, handoffRecordOf: () => ({ hosters: w.own.map((origin) => ({ origin })) }), ownEntrySeated: (x) => ownEntrySeated({ ...x, fetcher: async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) }) }) }, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true, entryCloseMs: Date.now() + 600000 }],
    fetch: async (u, o) => { const x = new URL(u); if (x.pathname === '/book') return { ok: true, status: 200, json: async () => (w.book ? w.book() : { positions: [{ entry: E1, shares: [typeof w.shares === 'function' ? w.shares() : w.shares, 0], cancelled: typeof w.cancelled === 'function' ? w.cancelled() : w.cancelled }] }) }; assert.equal(x.pathname, '/cancel'); const entry = x.searchParams.get('entry'), status = w.seat(x.origin); w.cancels.push({ at: x.origin, entry, good: verify(null, orderCancelId({ roundId: fromHex(R), entryId: fromHex(entry) }), publicKey, o.body) }); return { status, ok: status < 300, text: async () => (status === 404 ? 'this node holds no such entry' : w.why || '') }; } });
  // the join: the first seat has the entry at once; then what `w.end` says
  w.ARENA_LOBBY_ACT = { join(round) { const at = Number(w.ARENA_PICK_CHOSEN.orderIndex), entry = [E1, E2][w.n++], j = w.ARENA_JOIN = { state: 'joining', round }; w.ARENA_JOIN_REFUSED = null;
    (w.ARENA_ORDER_MADE = w.ARENA_ORDER_MADE || {})[round + ':' + at] = { entries: [entry], nodes: w.list, key: PK8, expiryMs: Date.now() + 60000 };
    w.ARENA_PICKED = { round, entryIdHex: entry, orderIndex: at, state: 'submitted' };
    setTimeout(() => { if (w.end === 'refused') { j.state = 'refused'; j.why = w.ARENA_JOIN_REFUSED = 'the seats refused the pick: the stake lock was not accepted: the federation did not decide on it within 60 s'; } else if (w.end === 'submitted') { j.state = 'picked'; w.ARENA_ORDER_MADE[round + ':' + at].holding = 1; w.ARENA_ORDER_MADE[round + ':' + at].need = 3; } else { j.state = 'picked'; w.ARENA_PICKED = { ...w.ARENA_PICKED, state: 'placed' }; } }, 700); return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = async () => JSON.parse(JSON.stringify(await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: Date.now() + 60000 }, { round: R, game: 'g', hosters: w.own.map((origin) => ({ origin })) })));
  w.asks = () => { const x = PAGE.indexOf("window.addEventListener('beforeunload', (e) => {"), f = new Function('window', `let h; window.addEventListener = (t, g) => { h = g; }; ${PAGE.slice(x, PAGE.indexOf('\n    });', x) + 8)} let asked = false; h({ preventDefault() { asked = true; } }); return asked;`); return f(w); };
  return w;
}
// every test has its own page and spends its time waiting for it: side by side
describe('an order that is not placed', { concurrency: 8 }, () => {
test('#6086 an order said to be not placed is cancelled at every seat of the round, signed with its own key', async () => {
  const w = page(); w.end = 'refused'; const got = await w.order();
  assert.equal(got.ok, false); assert.match(got.why, /did not decide on it/); await sleep(300);
  assert.deepEqual([...new Set(w.cancels.map((c) => c.at))].sort(), SEATS); assert.ok(w.cancels.every((c) => c.entry === E1 && c.good));
  w.end = 'placed'; assert.deepEqual((await w.order()).result.entry, E2, 'the cancel is with the seats: a new order is taken');
});
test('#6086 while the cancel is not with more than half of the seats no new order is taken; it is sent again until it is', async () => {
  const w = page(); w.end = 'refused'; w.seat = (at) => (at < SEATS[3] ? 202 : 503); await w.order(); await sleep(300); w.end = 'placed';
  const two = await w.order(); assert.equal(two.ok, false); assert.match(two.why, /its cancel is not with the round's nodes yet - nothing was locked/); assert.equal(w.n, 1); assert.equal(w.asks(), true);
  w.seat = () => 202; await sleep(2300); assert.equal(w.asks(), false); assert.equal((await w.order()).ok, true);
});
test('#6086 no seat holds the entry: nothing is left to cancel, the next order goes', async () => {
  const w = page(); w.end = 'refused'; w.seat = () => 404; await w.order(); await sleep(300); w.end = 'placed'; assert.equal((await w.order()).ok, true);
});
test('#6087 the game hears "placed" when enough seats hold the order, not when the first one has the entry; until then the tab asks before it is closed', async () => {
  const w = page(); w.end = 'placed'; const t0 = Date.now(), p = w.order(); await sleep(350); assert.equal(w.asks(), true, 'the tab closes without a word');
  const got = await p; assert.equal(got.result.entry, E1); assert.ok(Date.now() - t0 >= 650, `said after ${Date.now() - t0} ms`); assert.ok(got.result.expiry > Date.now()); assert.equal(w.asks(), false); assert.equal(w.cancels.length, 0);
});
test('#6087 every seat holds the entry and one of them its locks: after 180 s the game hears that it is not placed, and it is taken back', async () => {
  const w = page(); w.speed = 100; w.end = 'submitted'; const got = await w.order(); await sleep(300);
  assert.equal(got.ok, false, 'said placed'); assert.equal(new Set(w.cancels.map((c) => c.at)).size, 7);
});
const OTHERS = [8, 9, 10, 11, 12, 13, 14].map((i) => `https://s${i}.example`);
test('#6086 a list with seven seats that do not run the round: their 404 is no cancel, and the round\'s own seats are enough for one', async () => {
  const w = page(); w.list = [...SEATS, ...OTHERS]; w.end = 'refused'; w.seat = (at) => (OTHERS.includes(at) ? 404 : at === SEATS[0] ? 202 : 503); await w.order(); await sleep(300); w.end = 'placed';
  assert.equal((await w.order()).ok, false, 'one seat of the round has the cancel');
  w.seat = (at) => (OTHERS.includes(at) ? 404 : SEATS.indexOf(at) < 4 ? 202 : 503); await sleep(2300); assert.equal((await w.order()).ok, true);
  w.picks = [{ entryIdHex: E2, roundIdHex: R, nodes: w.list, order: { index: 1, sessionKeyPkcs8: PK8 } }]; assert.equal((await w.ARENA_ORDER_ACTS.cancel(E2)).ok, true, 'the player\'s own Cancel, taken by four of the seven');
});
const said = (w) => { w.told = []; w.handed = []; w.ARENA_HOSTED_SAY = (t, l) => w.told.push([t, ...l].join(' ')); w.ARENA_PLAY_FRAME_ORDER = (o) => { w.handed.push(o); return true; }; w.picks = [{ entryIdHex: E1, roundIdHex: R, pick: 0, stakeMsat: '100000', notPlaced: 'x', nodes: SEATS, order: { index: 0, limitPrice: 60000, orderExpiryMs: '0', sessionKeyPkcs8: PK8 } }]; };
test('#6086 the order has traded already: it stays his one bet, nothing is cancelled, the game gets it and the player is told', async () => {
  const w = page(); said(w); w.end = 'refused'; w.shares = 165000; w.cancelled = false; await w.order(); await sleep(300); assert.equal(w.cancels.length, 0);
  assert.equal(w.told.length, 1); assert.match(w.told[0], /did go in .*you can sell them there\. Another order now is a second bet/); assert.deepEqual([w.handed[0].entry, w.handed[0].cancelled, w.handed[0].stakeMsat], [E1, false, 100000]);
  assert.equal(w.picks[0].notPlaced, undefined); assert.equal(w.asks(), false);
});
test('#6086 a page that can tell nobody: the next order is refused once with the reason', async () => {
  const w = page(); w.end = 'refused'; w.shares = 165000; await w.order(); await sleep(300); w.end = 'placed';
  const two = await w.order(); assert.equal(two.ok, false); assert.match(two.why, /did trade before it could be taken back, so you hold its shares/); assert.equal((await w.order()).ok, true);
});
test('#6086 the order trades in the batch before its cancel: no new order until the seats\' books show the cancel', async () => {
  const w = page(); said(w); w.end = 'refused'; let at = 0; const late = () => at > 0 && Date.now() - at > 1500; w.shares = () => (late() ? 165000 : 0); w.cancelled = late;
  await w.order(); at = Date.now(); w.end = 'placed'; await sleep(300); assert.match((await w.order()).why, /its cancel is not with the round's nodes yet/);
  await sleep(2700); assert.equal(w.told.length, 1); assert.match(w.told[0], /My shares\. You are paid for them when the window closes/); assert.equal(w.handed[0].cancelled, true); assert.equal(w.n, 1);
});
test('#6087 the round closed meanwhile: its row is gone from the lobby, and the tab stops asking', async () => {
  const w = page(); w.end = 'refused'; w.seat = () => 409; w.why = 'the market closed at 05:00: no cancel after it'; const p = w.order(); await sleep(200); w.ARENA_LOBBY_ROWS = []; await p; await sleep(400); assert.equal(w.asks(), false);
  const c = page(); c.end = 'refused'; c.seat = () => 503; c.ARENA_LOBBY_ROWS[0].entryCloseMs = Date.now() + 1500; const q = c.order(); await sleep(200); c.ARENA_LOBBY_ROWS = []; await q; await sleep(3200); assert.equal(c.asks(), false);
});
test('#6087 only the seats that run the round count, under any address the page knows them by', () => {
  const w = page(), key = (i) => String(i).repeat(64); w.ARENACLIENT.handoffRecordOf = () => ({ hosters: [1, 2, 3].map((i) => ({ node: key(i), origin: SEATS[i - 1], endpoint: `wss://way.example/p${i}` })) });
  w.ARENA_BROWSER_STORE = () => ({ getItem: (k) => (k === 'arena.nodes.lobby' ? JSON.stringify([{ node: key(2), endpoint: 'https://two.example/' }, { node: key(9), endpoint: 'https://nine.example' }]) : null) });
  const S = w.ARENA_ORDER_ACTS.seatsOf(R); assert.equal(S.n, 3); assert.deepEqual([SEATS[0] + '/', 'https://way.example/p1', 'https://two.example', 'https://nine.example', SEATS[6]].map(S.of), [key(1), key(1), key(2), null, null]);
});
test('#6086 an order in no book yet: no new order while a batch cut before the cancel can still be signed; a batch that lapsed there for good holds nobody up', async () => {
  const w = page(); w.speed = 10; w.end = 'refused'; w.book = () => ({ positions: [], pending: ['1'] }); await w.order(); w.end = 'placed'; await sleep(300);
  assert.match((await w.order()).why, /its cancel is not with/); await sleep(3500); assert.equal((await w.order()).ok, true);
});
test('#6086 a book that shows the order without its cancel: the cancel goes out again, and no new order is taken', async () => {
  const w = page(); w.end = 'refused'; w.cancelled = false; await w.order(); w.end = 'placed'; await sleep(300); const n = w.cancels.length; await sleep(8000);
  assert.ok(w.cancels.length > n, 'sent once only'); assert.equal((await w.order()).ok, false); w.cancelled = true; await sleep(3500); assert.equal((await w.order()).ok, true);
});
test('#6086 an entry made after its order was said to be not placed is taken back as well', async () => {
  const w = page(); w.end = 'refused'; const join = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (x) => { join(x); w.ARENA_ORDER_MADE = {}; return true; }; await w.order(); assert.equal(w.cancels.length, 0);
  w.ARENA_ORDER_MADE = { [R + ':0']: { entries: [E2], nodes: SEATS, key: PK8 } }; w.ARENA_ORDER_ACTS.late(R, 0); await sleep(300); assert.equal(w.cancels.length, 7); assert.ok(w.cancels.every((c) => c.entry === E2));
});
test('#6086 a lock client that fails late speaks for its own order only, never for the next one', () => {
  const a = PAGE.indexOf("console.error('[arena] the stake lock was not accepted: ' + e.message);"), b = PAGE.indexOf('                });', a); assert.ok(a > 0 && b > a);
  const late = (thisJoin, now) => { const window = { ARENA_JOIN: now, ARENA_JOIN_REFUSED: null }; new Function('window', 'thisJoin', 'e', 'console', PAGE.slice(a, b))(window, thisJoin, new Error('block count'), { error() {} }); return window; };
  const next = { state: 'joining' }, w = late({ state: 'picked' }, next); assert.equal(w.ARENA_JOIN_REFUSED, null); assert.equal(next.state, 'joining');
  const placed = { state: 'picked' }; assert.equal(late(placed, placed).ARENA_JOIN_REFUSED, null); const own = { state: 'joining' }; assert.match(late(own, own).ARENA_JOIN_REFUSED, /not accepted by the guardians/); assert.equal(own.state, 'refused');
});
test('#6087 placed at three seats, and the tab asks on until five hold the order: it trades from five', async () => {
  const w = page(); w.end = 'placed'; const join = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (x) => { join(x); w.ARENA_ORDER_MADE[R + ':0'].holding = 3; return true; };
  assert.equal((await w.order()).ok, true); assert.equal(w.asks(), true); w.ARENA_ORDER_MADE[R + ':0'].holding = 5; await sleep(1200); assert.equal(w.asks(), false);
});
test('#6086 the word that the order traded waits until no request is open on the lobby\'s card', async () => {
  const a = PAGE.indexOf('      window.ARENA_HOSTED_SAY = '), b = PAGE.indexOf('\n', a), window = {}, shown = []; let open = true;
  new Function('window', 'document', 'card', 'close', 'setTimeout', PAGE.slice(a, b))(window, { getElementById: () => ({ classList: { contains: () => open } }) }, (t) => shown.push(t), () => {}, (f) => setTimeout(f, 20));
  window.ARENA_HOSTED_SAY('traded', []); await sleep(60); assert.deepEqual(shown, []); open = false; await sleep(60); assert.deepEqual(shown, ['traded']);
});
test('#6086 the close comes before the cancel is settled, or before anything is asked: the books are read once more after it, and an order that traded is said', async () => {
  for (const left of [2500, -100]) {   // a seat that hangs holds the cancel back past the close; a refusal that comes after the close
    const w = page(); said(w); w.end = 'refused'; w.cancelled = false; w.shares = 0; w.speed = 4; const f = w.fetch; w.fetch = (u, o) => (u.startsWith(SEATS[0]) ? new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 1000)) : f(u, o));
    const p = w.order(); w.ARENA_LOBBY_ROWS[0].entryCloseMs = w.Date.now() + 2800 + left; await p; w.shares = 165000; await sleep(200); assert.ok(w.told.length <= 1);
    await sleep(6500); assert.equal(w.told.length, 1, `${left}: he was not told`); assert.match(w.told[0], /did go in/); assert.equal(w.asks(), false);
  }
});
test('#6086 one book alone settles nothing', async () => {
  const w = page(); said(w); w.end = 'refused'; const f = w.fetch; let up = 1; w.shares = 0; w.fetch = (u, o) => (u.includes('/book') && SEATS.findIndex((s) => u.startsWith(s)) >= up ? Promise.reject(new Error('timeout')) : f(u, o));
  await w.order(); w.shares = 165000; w.end = 'placed'; await sleep(1500); assert.equal(w.told.length, 0); assert.equal((await w.order()).ok, false, 'settled on one book'); up = 7; await sleep(2500); assert.equal(w.told.length, 1);
});
// Up to f of the round's seats may say anything: shares they invent are no trade, and do not hold the player's next order until the close
const liars = (w, n) => { const f = w.fetch, lie = { entry: E1, shares: [165000, 0], cancelled: true }; w.fetch = async (u, o) => { const x = new URL(u);
  return x.pathname === '/book' && SEATS.indexOf(x.origin) < n ? { ok: true, status: 200, json: async () => ({ positions: [lie] }) } : f(u, o); }; };
// (these run 20 times faster than the clock and close 2 minutes on: the look after the close ends inside the test)
const soon = (w) => { w.speed = 20; w.ARENA_LOBBY_ROWS[0].entryCloseMs = w.Date.now() + 120000; };
test('#6086 two seats of seven invent shares: the player is not told that his order went in', async () => {
  const w = page(); said(w); liars(w, 2); soon(w); w.end = 'refused'; await w.order(); await sleep(7600); assert.deepEqual(w.told, []); assert.equal(w.handed.length, 0);
});
test('#6086 one seat invents shares: the next order goes once enough books show the cancel; the entry is looked at again after the close', async () => {
  const w = page(); said(w); liars(w, 1); soon(w); const t0 = Date.now(); w.end = 'refused'; await w.order();
  // (an order's own expiry is a minute of the clock, 3 s of this page: ordered as soon as the take-back is over)
  while (w.ARENA_ORDER_ACTS.takingBack(R) && Date.now() - t0 < 2500) await sleep(50);
  w.end = 'placed'; const two = await w.order(); assert.equal(two.ok, true, two.why); assert.equal(w.told.length, 0);
  // it had traded all the same, and the honest books show it only now: said after the close, so the entry was not taken as settled
  w.shares = 165000; w.cancelled = true; await sleep(Math.max(0, 7600 - (Date.now() - t0))); assert.equal(w.told.length, 1, 'he was not told'); assert.match(w.told[0], /did go in/);
});
// An order that never reached a batch is in no honest book: a row on f seats or fewer may be made up, and does not hold the player for the whole window. It is
// held for half a minute all the same (a batch cut before the cancel may still be certified, and its certificate spread), and looked at again after the close
test('#6086 an order in no honest book, one or two seats invent a row: held for a while, then the next order goes, and the entry is looked at again after the close', async () => {
  await Promise.all([1, 2].map(async (n) => {
    const w = page(); said(w); w.book = () => ({ positions: [] }); liars(w, n); w.speed = 10; w.ARENA_LOBBY_ROWS[0].entryCloseMs = w.Date.now() + 120000; const t0 = Date.now(); w.end = 'refused'; await w.order();
    await sleep(2200 - (Date.now() - t0)); assert.equal(w.ARENA_ORDER_ACTS.takingBack(R), true, `${n}: let go before a late batch could show`);
    while (w.ARENA_ORDER_ACTS.takingBack(R) && Date.now() - t0 < 6000) await sleep(50);
    w.end = 'placed'; const two = await w.order(); assert.equal(two.ok, true, `${n}: ${two.why}`); assert.equal(w.told.length, 0);
    w.book = () => ({ positions: [{ entry: E1, shares: [165000, 0], cancelled: true }] });   // it had traded all the same: every honest book shows it only now
    await sleep(14000 - (Date.now() - t0)); assert.equal(w.told.length, 1, `${n}: he was not told`); assert.match(w.told[0], /did go in/);
  }));
});
});
