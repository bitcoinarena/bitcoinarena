// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER'S 60 s ARE COUNTED ON THE BOOK (kanban #4901, the daily playtest #5112 2026-12-14 19:04Z): a paid Up/Down order tapped at 19:04:27
// with its 60 s expiry was confirmed at 19:04:30; the stake's lock into the round's federation (the wallet was in another one) took until
// 19:05:47, and every seat refused the entry, "that order's expiry has passed". index.html's order act keeps what was left of the order's life
// when the player confirmed and the entry counts it from the moment it is made, after the lock; an order already expired at Confirm is refused
// in words before anything is locked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);

// the confirmation acts (from their comment to openMoney), as the page has them - as hosted-confirm-4506.test.js runs them
function acts() {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joined = [];
  Object.assign(w, {
    location: loc, URLSearchParams, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 100 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, stakeSats: 100 }];
      w.ARENA_LOBBY_ACT = { join: (id) => { joined.push({ id, chosen: { ...w.ARENA_PICK_CHOSEN } }); setTimeout(() => { w.ARENA_PICKED = { round: id, entryIdHex: 'ee'.repeat(32) }; }, 20); return true; } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, joined };
}

test('#4901 a confirmed order keeps what was left of its life; the entry counts it from when it is made', async () => {
  const { w, joined } = acts();
  const t0 = Date.now();
  const out = await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 60000, size: 165, expiry: t0 + 60000 }, { round: R, game: G, index: 0 });
  assert.equal(out.ok, true);
  assert.equal(joined.length, 1);
  const c = joined[0].chosen;
  assert.equal(c.orderExpiryMs, t0 + 60000, 'the expiry the player confirmed is kept');
  assert.ok(c.orderLifeMs > 55000 && c.orderLifeMs <= 60000, `the life left at Confirm: ${c.orderLifeMs}`);
  // the entry made 77 s later (the lock) expires 60 s after it is made, not before it reached a seat
  assert.equal(typeof w.ARENA_ORDER_EXPIRY_AT, 'function', 'index.html has no ARENA_ORDER_EXPIRY_AT');
  const at = w.ARENA_ORDER_EXPIRY_AT(c, t0 + 77000);
  assert.ok(at > t0 + 77000 + 55000, `the entry's expiry ${at - t0} ms after the tap`);
  // made at once: the confirmed expiry stands (never earlier)
  assert.ok(w.ARENA_ORDER_EXPIRY_AT(c, t0) >= t0 + 60000);
});

test('#4901 an order without a life kept (the lobby\'s own market page) and an order until the close are unchanged', () => {
  const { w } = acts();
  assert.equal(w.ARENA_ORDER_EXPIRY_AT({ orderExpiryMs: 1000 }, 5000), 1000);
  assert.equal(w.ARENA_ORDER_EXPIRY_AT({ orderExpiryMs: 0, orderLifeMs: 60000 }, 5000), 0, '0: until the market closes');
  assert.equal(w.ARENA_ORDER_EXPIRY_AT({ orderExpiryMs: '7000', orderLifeMs: 2000 }, 9000), 11000);
});

test('#4901 an order whose expiry passed before Confirm is refused in words, nothing joined or locked', async () => {
  const { w, joined } = acts();
  const out = await w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 60000, size: 165, expiry: Date.now() - 1000 }, { round: R, game: G, index: 0 });
  assert.equal(out.ok, false);
  assert.match(out.why, /expiry passed before it was confirmed.*nothing was locked/);
  assert.deepEqual(joined, []);
});

test('#4901 the entry and the tab\'s order record carry the expiry counted from when the entry is made', () => {
  const a = PAGE.indexOf('      const chosen = pickFor(named.roundIdHex);');
  const b = PAGE.indexOf('const recordOf = (eid, state)', a);
  assert.ok(a > 0 && b > a);
  const s = PAGE.slice(a, b);
  const fix = s.indexOf('chosen.orderExpiryMs = window.ARENA_ORDER_EXPIRY_AT(chosen)');
  assert.ok(fix > 0, 'the chosen order\'s expiry is counted again before its entry is made');
  assert.ok(fix < s.indexOf('ARENACLIENT.entryFor('), 'before the entry');
  assert.match(s, /orderExpiryMs: BigInt\(chosen\.orderExpiryMs \|\| 0\)/);
});
