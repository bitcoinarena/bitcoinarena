// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5217 (WebKit, devnet round cab76bcf 2026-12-16): an Up or Down order, its cancel, then an order again - the lobby answered the
// cancelled entry, no new order and no new lock. The first order's join was still sending its pick to the slower seats; the second order's
// join answered "already joining" and the first join's late "placed" line set ARENA_PICKED to its own entry, which the second confirm took.
// The lobby's own confirm (ARENA_CONFIRM_ACTS.order) and confirmJoin run here in a small window with the join played by a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = HTML.indexOf(from); assert.ok(a > 0, from); const b = HTML.indexOf(to, a); assert.ok(b > a, to); return HTML.slice(a, b); };
const CONFIRM = cut('    // kanban #5217: this tab\'s join of `round` is still going', '    // THE CANCEL AND THE SELL OF AN ORDER THIS TAB HOLDS');
const ORDER = cut('      order: (req, rec) => {', '      // kanban #5121b, #5126: a cancel or a sell of an order this tab placed');

function lobby() {
  const store = new Map();
  const window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, ARENA_JOIN: null, ARENA_PICKED: null };
  let n = 0;
  // the join: entered at once (submitted: the confirm may answer), sent on to the slower seats for 400 ms, then 'picked' (as the page does)
  window.ARENA_LOBBY_ACT = { join(round) {
    const g = window.ARENA_JOIN;
    if (g && g.state === 'joining' && g.round === round) return true;   // the page's "already-joining"
    const chosen = window.ARENA_PICK_CHOSEN, entry = ['aa', 'bb', 'cc'][n++];
    const join = window.ARENA_JOIN = { state: 'joining', round };
    setTimeout(() => { window.ARENA_PICKED = { round, entryIdHex: entry, state: 'submitted', ask: chosen.ask || null }; }, 30);
    setTimeout(() => { window.ARENA_PICKED = { round, entryIdHex: entry, state: 'placed', ask: chosen.ask || null }; join.state = 'picked'; window.ARENA_PICK_CHOSEN = null; }, 400);
    return true;
  } };
  const ctx = vm.createContext({ window, setInterval, clearInterval, setTimeout, Date, Math, Number, String, Promise, console,
    confirmLobbyFor: async () => {}, ARENACLIENT: { confirmOrderMost: () => 51 } });
  vm.runInContext(`${CONFIRM}\nwindow.order = { ${ORDER} };`, ctx);
  return { window, order: (req) => window.order.order(req, { game: 'g' }) };
}
const plain = (x) => JSON.parse(JSON.stringify(x));   // answers made in the page's vm realm
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#5217 a second order while the first is still going in is refused, never answered with the first entry; once it is in, a new entry', async () => {
  const { order } = lobby();
  const req = { round: 'r1', side: 'up', price: 51, expiry: 0, size: 1 };
  const first = await order(req);
  assert.deepEqual(plain(first), { ok: true, result: { entry: 'aa' } });
  // cancelled at once, and ordered again while the first join still sends its pick (WebKit's timing)
  const second = await order(req);
  assert.equal(second.ok, false, `the second order: ${JSON.stringify(second)}`);
  assert.match(second.why, /your last order in this round is still going in - nothing was locked/);
  await sleep(500);
  const third = await order(req);
  assert.deepEqual(plain(third), { ok: true, result: { entry: 'bb' } }, 'a new order, a new entry');
});

test('#5217 a confirm takes only the entry of its own order', async () => {
  const { window, order } = lobby();
  const p = order({ round: 'r2', side: 'down', price: 40, expiry: 0, size: 1 });
  // another order's late line (its own ask) lands first: not taken
  await sleep(5); window.ARENA_PICKED = { round: 'r2', entryIdHex: 'old', state: 'placed', ask: 'another' };
  assert.deepEqual(plain(await p), { ok: true, result: { entry: 'aa' } });
});
