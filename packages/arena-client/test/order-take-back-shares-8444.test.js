// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8444: one seat's malformed book row never keeps the cancel of an order said to be not placed from going out.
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

// ONE seat of 7 answers GET /book with a row for the player's entry whose `shares` is not a list. The other six are honest.
function oneBadSeat(w) {
  const honest = w.fetch;
  w.fetch = async (u, o) => { const x = new URL(u); if (x.origin === SEATS[6] && x.pathname === '/book') return { ok: true, status: 200, json: async () => ({ positions: [{ entry: E1, shares: [{ toString: 0, valueOf: 0 }] }] }) }; return honest(u, o); };
}
test('CRITIC one seat with a malformed /book row does not stop the take-back of a "not placed" order', async () => {
  const w = page(); oneBadSeat(w); w.end = 'refused'; const got = await w.order(); assert.equal(got.ok, false); await sleep(600);
  const cancelledAt = new Set(w.cancels.map((c) => c.at)).size;
  w.end = 'placed'; const two = await w.order();
  console.log('seats sent the cancel:', cancelledAt, '| entries made:', w.n, '| second order ok:', two.ok, '| log:', w.lines.filter((l) => /6086/.test(l)).join(' / ').slice(0, 300));
  assert.equal(cancelledAt, 7, 'the cancel of the order said to be not placed went to no seat');
});
