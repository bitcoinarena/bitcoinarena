// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6086, #6087 (found with the TLA+ model): the page said "not placed" when the federation had not answered after 60 s and sent no cancel - the lock taken a
// moment later, the first order traded beside the player's second one. And it said "placed" at the first seat that took the entry, before any lock. The page's own
// confirmation and order acts over seven stand-in seats and a stand-in join.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync, verify } from 'node:crypto';
import { orderCancelId } from '../src/market.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { publicKey, privateKey } = generateKeyPairSync('ed25519'), PK8 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
function page() {
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), store = new Map(), w = { cancels: [], seat: () => 202, n: 0, picks: [] };
  assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, crypto: globalThis.crypto,
    ARENACLIENT: { confirmOrderMost: () => 51, fromHex, toHex, orderCancelId }, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true, entryCloseMs: Date.now() + 600000 }],
    fetch: async (u, o) => { const x = new URL(u); assert.equal(x.pathname, '/cancel'); const entry = x.searchParams.get('entry'), status = w.seat(x.origin); w.cancels.push({ at: x.origin, entry, good: verify(null, orderCancelId({ roundId: fromHex(R), entryId: fromHex(entry) }), publicKey, o.body) }); return { status, ok: status < 300, text: async () => (status === 404 ? 'this node holds no such entry' : '') }; } });
  // the join: the first seat has the entry at once; then what `w.end` says
  w.ARENA_LOBBY_ACT = { join(round) { const at = Number(w.ARENA_PICK_CHOSEN.orderIndex), entry = [E1, E2][w.n++], j = w.ARENA_JOIN = { state: 'joining', round }; w.ARENA_JOIN_REFUSED = null;
    (w.ARENA_ORDER_MADE = w.ARENA_ORDER_MADE || {})[round + ':' + at] = { entries: [entry], nodes: SEATS, key: PK8, expiryMs: Date.now() + 60000 };
    w.ARENA_PICKED = { round, entryIdHex: entry, orderIndex: at, state: 'submitted' };
    setTimeout(() => { if (w.end === 'refused') { j.state = 'refused'; j.why = w.ARENA_JOIN_REFUSED = 'the seats refused the pick: the stake lock was not accepted: the federation did not decide on it within 60 s'; } else { j.state = 'picked'; w.ARENA_PICKED = { ...w.ARENA_PICKED, state: 'placed' }; } }, 700); return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = async () => JSON.parse(JSON.stringify(await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: Date.now() + 60000 }, { round: R, game: 'g' })));
  w.asks = () => { const x = PAGE.indexOf("window.addEventListener('beforeunload', (e) => {"), f = new Function('window', `let h; window.addEventListener = (t, g) => { h = g; }; ${PAGE.slice(x, PAGE.indexOf('\n    });', x) + 8)} let asked = false; h({ preventDefault() { asked = true; } }); return asked;`); return f(w); };
  return w;
}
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
