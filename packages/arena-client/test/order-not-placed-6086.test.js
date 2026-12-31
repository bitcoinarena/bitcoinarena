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
import { orderCancelId, orderPlacedSeats, ENTRY_WAIT_MS } from '../src/market.js';
import { ownEntrySeated } from '../src/page-lock.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { publicKey, privateKey } = generateKeyPairSync('ed25519'), PK8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
// what a join notes of the entry it made, with its own press
const makes = (press, entry, nodes = SEATS) => { const made = press.made = press.made || { round: R, entries: [], nodes: [] }; Object.assign(made, { entries: made.entries.concat(entry), nodes, key: PK8, index: press.orderIndex, expiryMs: Date.now() + 60000 }); return made; };
function page(kept = [], store = new Map()) {
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), w = { store, cancels: [], seat: () => 202, n: 0, picks: JSON.parse(JSON.stringify(kept)), lines: [], list: SEATS, own: SEATS, shares: 0, cancelled: true, speed: 1 }, T0 = Date.now();
  assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log: (t) => w.lines.push(String(t)), warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date: { now: () => T0 + (Date.now() - T0) * w.speed }, Promise, setTimeout: (f, ms) => setTimeout(f, ms / w.speed), clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => null, ARENACLIENT: { confirmOrderMost: () => 51, fromHex, toHex, orderCancelId, ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: w.own.map((origin) => ({ origin })) }), ownEntrySeated: (x) => ownEntrySeated({ ...x, fetcher: async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(0) }) }) }, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true, entryCloseMs: Date.now() + 600000 }],
    fetch: async (u, o) => { const x = new URL(u); if (x.pathname === '/book') return { ok: true, status: 200, json: async () => (w.book ? w.book() : { positions: [{ entry: E1, shares: [typeof w.shares === 'function' ? w.shares() : w.shares, 0], cancelled: typeof w.cancelled === 'function' ? w.cancelled() : w.cancelled }] }) }; assert.equal(x.pathname, '/cancel'); const entry = x.searchParams.get('entry'), status = w.seat(x.origin); w.cancels.push({ at: x.origin, entry, good: verify(null, orderCancelId({ roundId: fromHex(R), entryId: fromHex(entry) }), publicKey, o.body) }); return { status, ok: status < 300, text: async () => (status === 404 ? 'this node holds no such entry' : w.why || '') }; } });
  // the join: the first seat has the entry at once; then what `w.end` says
  w.ARENA_LOBBY_ACT = { join(round, { press }) { const entry = [E1, E2][w.n++], j = w.ARENA_JOIN = press.join = { state: 'joining', round }; w.press = press; makes(press, entry, w.list);
    press.picked = { entryIdHex: entry, state: 'submitted' };
    if (w.record) w.rememberPick(rec(entry, { index: press.orderIndex, closeMs: w.ARENA_LOBBY_ROWS[0].entryCloseMs }));
    setTimeout(() => { if (w.end === 'refused') { j.state = 'refused'; j.why = press.refused = 'the seats refused the pick: the stake lock was not accepted: the federation did not decide on it within 60 s'; } else if (w.end === 'submitted') { j.state = 'picked'; press.made.holding = 1; press.made.need = 3; } else { j.state = 'picked'; press.picked = { ...press.picked, state: 'placed' }; } }, 700); return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = async () => JSON.parse(JSON.stringify(await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: Date.now() + 60000 }, { round: R, game: 'g', hosters: w.own.map((origin) => ({ origin })) })));
  w.asks = () => { const x = PAGE.indexOf("window.addEventListener('beforeunload', (e) => {"), f = new Function('window', `let h; window.addEventListener = (t, g) => { h = g; }; ${PAGE.slice(x, PAGE.indexOf('\n    });', x) + 8)} let asked = false; h({ preventDefault() { asked = true; } }); return asked;`); return f(w); };
  return w;
}
// the tab's record of an order, as it survives a reload in sessionStorage
function rec(entry, { index = 0, closeMs = Date.now() + 600000, key = PK8, ...more } = {}) {
  return { entryIdHex: entry, roundIdHex: R, pick: 0, stakeMsat: '100000', entryCloseMs: String(closeMs), nodes: SEATS, order: { index, limitPrice: 60000, orderExpiryMs: '0', state: 'submitted', ...(key ? { sessionKeyPkcs8: key } : {}) }, ...more };
}
// the tab after a reload: its records, and the word in the key of its own, as the page left both
const left = (...records) => page(records, new Map([['arena.order.notplaced', JSON.stringify(Object.fromEntries(records.map((p) => [p.entryIdHex,
  { round: R, index: p.order.index, why: p.notPlaced, closeMs: Number(p.closeMs || p.entryCloseMs), nodes: p.nodes, state: p.takenBack ? 'back' : 'open' }])))]]));
// the game package's naming pass as it is: the records read at its start, each written back whole after its seat answered
async function nameOrders(w, answered) { for (const p of w.readPicks().filter((x) => x.order && !x.named && x.entryIdHex)) { await answered; w.rememberPick(Object.assign({}, p, { named: true })); } }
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
const said2 = (w) => { w.told = []; w.handed = []; w.ARENA_HOSTED_SAY = (t, l) => w.told.push([t, ...l].join(' ')); w.ARENA_PLAY_FRAME_ORDER = (o) => { w.handed.push(o); return true; }; };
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
  w.ARENA_BROWSER_STORE = () => ({ getItem: (k) => (k === 'arena.nodes.lobby.2' ? JSON.stringify([{ node: key(2), endpoint: 'https://two.example/' }, { node: key(9), endpoint: 'https://nine.example' }]) : null) });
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
  const w = page(); w.end = 'refused'; const join = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (...x) => { join(...x); w.press.made.entries.length = 0; return true; }; await w.order(); assert.equal(w.cancels.length, 0);
  w.ARENA_ORDER_ACTS.late(makes(w.press, E2)); await sleep(300); assert.equal(w.cancels.length, 7); assert.ok(w.cancels.every((c) => c.entry === E2));
});
// A KEPT ORDER THAT GOES IN BESIDE THE PRESS, UNDER THE PRESS'S OWN NUMBER (kanban #7814): a tab opened anew counts from 0 again, and an older page's record names no number
const beside = (end = null) => { const w = page(), kept = { orderIndex: 0 }; w.ARENA_LOBBY_ACT = { join(round, { press }) { const j = w.ARENA_JOIN = press.join = { state: 'joining', round }; w.press = press;
  setTimeout(() => { w.ARENA_ORDER_ACTS.late(makes(kept, E1)); if (end) { j.state = 'refused'; j.why = press.refused = end; } }, 50); return true; } }; return { w, kept }; };
test('#7814 a refused press takes back only what it made itself: the kept order that goes in beside it, before the refusal or after it, stays, whatever its number', async () => {
  const { w, kept } = beside('That one is sent. Nothing was locked for this one.'), got = await w.order(); await sleep(400);
  assert.deepEqual([got.ok, w.press.orderIndex, kept.made.index, w.cancels.length, w.asks()], [false, 0, 0, 0, false]); assert.match(got.why, /That one is sent/);
  w.ARENA_ORDER_ACTS.late(makes(kept, E2)); await sleep(300); assert.equal(w.cancels.length, 0, 'made after the refusal');
  w.ARENA_ORDER_ACTS.late(makes(w.press, E2)); await sleep(300); assert.deepEqual([...new Set(w.cancels.map((c) => c.entry))], [E2], 'its own late one is taken back');
});
test('#7814 a press that never hears is not told as placed on the entry of the kept order', async () => {
  const { w } = beside(); w.speed = 100; const got = await w.order(); await sleep(300);
  assert.deepEqual([got.ok, w.cancels.length], [false, 0]);
});
test('#6086 a lock client that fails late speaks for its own order only, never for the next one', () => {
  const a = PAGE.indexOf("console.error('[arena] the stake lock was not accepted: ' + e.message);"), b = PAGE.indexOf('                });', a); assert.ok(a > 0 && b > a);
  const late = (thisJoin, now) => { const window = { ARENA_JOIN: now, ARENA_JOIN_REFUSED: null }, pressed = {}; new Function('window', 'thisJoin', 'refuse', 'pressed', 'e', 'console', PAGE.slice(a, b))(window, thisJoin, (why) => { pressed.refused = window.ARENA_JOIN_REFUSED = why; }, pressed, new Error('block count'), { error() {} }); return window; };
  const next = { state: 'joining' }, w = late({ state: 'picked' }, next); assert.equal(w.ARENA_JOIN_REFUSED, null); assert.equal(next.state, 'joining');
  const placed = { state: 'picked' }; assert.equal(late(placed, placed).ARENA_JOIN_REFUSED, null); const own = { state: 'joining' }; assert.match(late(own, own).ARENA_JOIN_REFUSED, /not accepted by the guardians/); assert.equal(own.state, 'refused');
});
test('#6087 placed at three seats, and the tab asks on until five hold the order: it trades from five', async () => {
  const w = page(); w.end = 'placed'; const join = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (...x) => { join(...x); w.press.made.holding = 3; return true; };
  assert.equal((await w.order()).ok, true); assert.equal(w.asks(), true); w.press.made.holding = 5; await sleep(1200); assert.equal(w.asks(), false);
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

// THE PAGE IS LOADED AGAIN: everything the page held in memory is gone, the tab's records (sessionStorage) stay
test('#6086 said not placed and reloaded before a cancel was taken: the cancel goes to the round\'s seats, a new order waits for it, and a settled one is sent no more', async () => {
  const w = page(); w.record = true; w.end = 'refused'; w.seat = () => 503; await w.order(); await sleep(300);
  assert.deepEqual([w.picks[0].notPlaced.includes('did not decide on it'), w.picks[0].takenBack, Number(w.picks[0].closeMs)], [true, false, w.ARENA_LOBBY_ROWS[0].entryCloseMs]);
  const v = page(w.picks, w.store); w.seat = () => 202; v.seat = () => 503; v.n = 1; v.end = 'placed'; await sleep(300);
  assert.deepEqual([...new Set(v.cancels.map((c) => c.at))].sort(), SEATS); assert.ok(v.cancels.every((c) => c.entry === E1 && c.good));
  const two = await v.order(); assert.equal(two.ok, false); assert.match(two.why, /its cancel is not with/); assert.equal(v.asks(), true);
  v.seat = () => 202; await sleep(2500); assert.equal(v.asks(), false); assert.equal((await v.order()).ok, true); assert.equal(v.picks[0].takenBack, true); assert.ok(v.picks[0].notPlaced);
  const u = page(v.picks, v.store); await sleep(500); assert.equal(u.cancels.length, 0, 'sent again after it was settled');
});
test('#6086 reloaded and the order traded meanwhile: nothing is cancelled, it is said, and its record says placed', async () => {
  const v = left(rec(E1, { notPlaced: 'x', takenBack: false })); said2(v); v.shares = 165000; v.cancelled = false; await sleep(400);
  assert.equal(v.cancels.length, 0); assert.equal(v.told.length, 1); assert.match(v.told[0], /did go in/); assert.equal(v.picks[0].notPlaced, undefined); assert.equal(v.picks[0].order.state, 'placed');
});
test('#6086 reloaded while the order was still going in: it was never said to be not placed and is not cancelled; nor after the close', async () => {
  const going = page([rec(E1)]), past = left(rec(E1, { notPlaced: 'x', takenBack: false, closeMs: Date.now() - 1000 })); await sleep(500);
  assert.equal(going.cancels.length + past.cancels.length, 0); assert.equal(going.asks(), false); assert.equal(past.asks(), false);
});
test('#6086 a second start in the same page takes each order back once; two entries of one order are both taken', async () => {
  const v = left(rec(E1, { notPlaced: 'x', takenBack: false }), rec(E2, { notPlaced: 'x', takenBack: false })); v.ARENA_ORDER_ACTS.resume(); await sleep(400); v.ARENA_ORDER_ACTS.resume(); await sleep(400);
  assert.equal(v.cancels.filter((c) => c.entry === E1).length, 7); assert.equal(v.cancels.filter((c) => c.entry === E2).length, 7);
});
test('#6086 reloaded and the tab holds no key and no seed: nothing is sent, one line says so', async () => {
  const v = left(rec(E1, { notPlaced: 'x', takenBack: false, key: null })); await sleep(500);
  assert.equal(v.cancels.length, 0); assert.equal(v.lines.filter((l) => /#6086/.test(l)).length, 1); assert.equal(v.asks(), false);
});
test('#6086 a record written again after the order was said to be not placed keeps the mark; one that traded gets none back', async () => {
  const a = PAGE.indexOf('        const keptOrderOf = '), b = PAGE.indexOf('        const t0 = performance.now();', a); assert.ok(a > 0 && b > a);
  const w = page(); w.record = true; w.end = 'refused'; w.seat = () => 503; await w.order(); await sleep(300);
  const again = (eid, state) => new Function('window', 'readPicks', 'ARENACLIENT', 'named', 'chosen', 'sessionKeyPkcs8', 'made', `${PAGE.slice(a, b)} return recordOf(${JSON.stringify(eid)}, ${JSON.stringify(state)});`)(w, w.readPicks, { pickRecord: (x) => ({ entryIdHex: x.entryIdHex, roundIdHex: x.roundIdHex }) }, { roundIdHex: R }, { limitPrice: 60000, orderIndex: 0 }, PK8, w.press.made);
  assert.equal(again(E1, 'submitted').takenBack, false); assert.ok(again(E1, 'placed').notPlaced);
  assert.ok(again(E2, 'submitted').notPlaced, 'an entry made after the word');
  const { notPlaced: _n, ...traded } = w.picks[0]; w.rememberPick(traded); assert.equal(again(E1, 'placed').notPlaced, undefined);
  w.seat = () => 202;
});
test('#6086 another tab\'s placed order, restored under the same number, gets no word and is not cancelled after a reload', async () => {
  const w = page(); w.record = true; w.end = 'refused'; w.seat = () => 503; const p = w.order(); await sleep(200);
  const other = rec(E2, { key: null }); other.order.restored = true; w.rememberPick(other); await p; await sleep(300);
  const of = (x, e) => x.picks.find((r) => r.entryIdHex === e);
  assert.equal(of(w, E2).notPlaced, undefined); assert.ok(of(w, E1).notPlaced);
  const v = page(w.picks, w.store); v.seat = () => 202; await sleep(600);
  assert.deepEqual([...new Set(v.cancels.map((c) => c.entry))], [E1]); assert.equal(of(v, E2).notPlaced, undefined);
  w.seat = () => 202;
});
test('#6086 the naming pass writes its old copy over the word: the order is taken back after a reload all the same, and the record says so again', async () => {
  const w = page(); w.record = true; w.end = 'refused'; w.seat = () => 503; const p = w.order(); await sleep(200);
  let answer; const naming = nameOrders(w, new Promise((r) => { answer = r; })); await p; await sleep(100); answer(); await naming;
  assert.equal(w.picks[0].notPlaced, undefined, 'the pass wiped nothing'); const wiped = JSON.parse(JSON.stringify(w.picks));
  const v = page(wiped, w.store); v.seat = () => 503; await sleep(300);
  assert.deepEqual([...new Set(v.cancels.map((c) => c.at))].sort(), SEATS); assert.ok(v.picks[0].notPlaced); assert.equal(v.picks[0].takenBack, false); assert.equal(v.picks[0].named, true);
  await sleep(3000); assert.ok(w.picks[0].notPlaced, 'a take-back step writes it again'); w.seat = v.seat = () => 202;
});
test('#6086 reloaded after the round closed and the order had traded: no cancel, and it is told once, over two reloads', async () => {
  const w = page(); w.record = true; w.end = 'refused'; w.seat = () => 503; w.ARENA_LOBBY_ROWS[0].entryCloseMs = Date.now() + 1500; await w.order(); await sleep(1500);
  const v = page(w.picks, w.store); said2(v); v.speed = 20; v.shares = 165000; await sleep(1500);
  assert.equal(v.cancels.length, 0); assert.equal(v.told.length, 1, 'he was not told'); assert.match(v.told[0], /did go in/); assert.equal(v.asks(), false);
  const u = page(v.picks, v.store); said2(u); u.speed = 20; u.shares = 165000; await sleep(1500); assert.equal(u.told.length, 0, 'told twice'); assert.equal(u.cancels.length, 0);
});
test('#6086 let go in doubt, then reloaded: no cancel, and after the close the books are read again and the order that traded is told', async () => {
  const w = page(); said2(w); w.speed = 10; w.record = true; w.end = 'refused'; w.ARENA_LOBBY_ROWS[0].entryCloseMs = w.Date.now() + 120000;
  let i = 0; w.book = () => ({ positions: [{ entry: E1, shares: [i++ % 7 < 2 ? 165000 : 0, 0], cancelled: true }] });
  await w.order(); await sleep(3500); assert.equal(w.picks[0].takenBack, true); assert.equal(w.told.length, 0);
  const v = page(w.picks, w.store); said2(v); v.speed = 20; v.shares = 165000; await sleep(300); assert.equal(v.asks(), false); await sleep(8000);
  assert.equal(v.cancels.length, 0); assert.equal(v.told.length, 1, 'he was not told'); assert.match(v.told[0], /did go in/);
});
test('#6086 a storage that throws: the confirmation still answers, and the order is taken back in this page', async () => {
  const w = page([], { get() { throw new Error('refused'); }, set() { throw new Error('refused'); } }); w.record = true; w.end = 'refused'; const got = await w.order(); await sleep(400);
  assert.equal(got.ok, false); assert.match(got.why, /did not decide on it/); assert.equal(new Set(w.cancels.map((c) => c.at)).size, 7); assert.equal(w.picks[0].takenBack, true); assert.equal(w.asks(), false);
});
});
