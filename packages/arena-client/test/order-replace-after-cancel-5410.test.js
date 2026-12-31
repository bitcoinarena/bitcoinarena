// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SECOND ORDER IS ITS OWN ENTRY (kanban #5410, Up or Down v34 on the protocol-42 devnet, round 8c6f4e08, 14:18Z): A placed Up 100 @ 0.5;
// its lock was refused once (the federation's status read timed out after 20 s), so that join was still going when A cancelled the order and
// placed it again. The seats got ONE entry from A (000e95962339...): the first order's join, its lock retried at 14:18:29, set ARENA_PICKED for
// the round, and the second order's confirmation - which waits for ARENA_PICKED of the same round only - took that entry as its own. The
// frame listed the second order under the cancelled order's entry id, A's wallet never paid for it, and at 14:19:29 its stake "came back in
// full": the order the player saw as placed was never on the book.
// index.html's order act gives each order its own number (arena.order.next.<round>); the entry it reports must be the one made for that
// number, never an earlier order's entry that finished late.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);
const E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32);

// the confirmation acts (from their comment to openMoney), as order-expiry-on-book-4901.test.js runs them; the lobby's join is held by the
// test: each join is kept with the order number it was started for and finished when the test says
function acts() {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  const store = new Map();
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) } };
  w.window = w;
  const joins = [];
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 51 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, stakeSats: 51 }];
      // the lobby's join: a join for this round already going is not started again (it answers no, as the page's join does for another choice in
      // flight); its entry is made for the order number it started with
      w.ARENA_LOBBY_ACT = { join: (id, { press }) => {
        const going = joins.find((j) => j.id === id && !j.done);
        if (going) { w.ARENA_JOIN_ANSWER = { ok: false, why: 'still placed' }; return false; }
        joins.push({ id, orderIndex: press.orderIndex, press, done: false });
        return true;
      } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  // a join finishing: the page writes the entry it made into its press (as index.html's join does after the lock)
  const finish = (j, entryIdHex) => { j.done = true; j.press.picked = { entryIdHex, state: 'placed' }; };
  return { w, joins, finish };
}

test('#5410 a second order of the same round is not answered with the entry of the first order\'s join that finished late', async () => {
  const { w, joins, finish } = acts();
  const req = { kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: 0 };
  // order 1: confirmed, its join starts (order number 0) and is still going (its lock is retried)
  const first = w.ARENA_CONFIRM_ACTS.order(req, { round: R, game: G, index: 0 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(joins.length, 1);
  assert.equal(joins[0].orderIndex, 0);
  // order 2 (placed again after a cancel): its own number
  const second = w.ARENA_CONFIRM_ACTS.order(req, { round: R, game: G, index: 0 });
  await new Promise((r) => setTimeout(r, 50));
  // the first order's join now finishes, with the first order's entry
  finish(joins[0], E1);
  const plain = async (p) => JSON.parse(JSON.stringify(await p));
  assert.deepEqual(await plain(first), { ok: true, result: { entry: E1 } });
  // the second order is never reported as placed under the first order's entry: it says at once that it was not placed
  assert.deepEqual(await plain(second), { ok: false, why: 'still placed' });
  // and asked again now, it is an order of its own
  const third = w.ARENA_CONFIRM_ACTS.order(req, { round: R, game: G, index: 0 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(joins.length, 2); assert.notEqual(joins[1].orderIndex, joins[0].orderIndex);
  finish(joins[1], E2);
  assert.deepEqual(await plain(third), { ok: true, result: { entry: E2 } });
});
