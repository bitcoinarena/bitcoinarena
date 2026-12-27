// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER WHOSE JOIN RAN PAST THE CONFIRMATION'S WAIT (kanban #5979, daily play test 2026-12-20, WebKit, Up or Down b2ed0cd1): player B's
// confirmed order waited its fixed 180 s (confirmJoin in index.html) and was answered "no seat took the entry in 180 s" at 13:04:18Z - the
// game said "not asked". The join it had started went on and seated the entry at 13:04:20.97Z on all 7 seats, its money locked and refunded at
// the close, and the game showed no order. confirmJoin was never given `mine` for orders, so the #5858 look for this page's own seated entry
// never ran. Now: an order's entries are kept by its number (ARENA_ORDER_MADE) and passed as `mine`; past the wait, while the join it started is
// still going, its own result is waited for, or the round's close, whichever comes first, before "not asked" is said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32), E1 = 'e1'.repeat(32), E0 = 'e0'.repeat(32);
const NODES = ['https://seats.example/guardian-1', 'https://seats.example/guardian-2', 'https://seats.example/guardian-3'];

// the confirmation acts (from their comment to openMoney), run as confirm-own-entry-5858.test.js runs them; the lobby's join is the test's: it
// starts a join for the round that stays 'joining' until the test ends it; the clock can be moved on (`skip`) so 180 s pass in a moment
function acts({ closeInMs = 600000, held = [] } = {}) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  let off = 0;
  const RealDate = Date;
  class FakeDate extends RealDate { static now() { return RealDate.now() + off; } }
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joins = [], looked = [];
  const rows = [{ id: R, joinable: true, stakeSats: 100, entryCloseMs: RealDate.now() + closeInMs }];
  Object.assign(w, {
    location: loc, URLSearchParams, Date: FakeDate, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 51,
      // the seats' word on this page's own entries (page-lock.js ownEntrySeated): held when the test says so
      ownEntrySeated: async ({ entryIds, nodes }) => { looked.push({ entryIds, nodes });
        const id = entryIds.find((e) => held.includes(e)); return id ? { entryId: id, heldBy: nodes.slice() } : null; } },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ACT = { join: (id) => {
        joins.push({ id, orderIndex: w.ARENA_PICK_CHOSEN && w.ARENA_PICK_CHOSEN.orderIndex });
        w.ARENA_JOIN = { state: 'joining', why: '', stage: '', round: id, kindKnown: true };
        w.ARENA_JOIN_ANSWER = { ok: true, why: '', code: '', round: id };
        return true;
      } };
      w.ARENA_LOBBY_ROWS = rows;
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  w.showTheLobbyIfOneWasNamed();
  // what index.html's order join does before its entry goes out: the entry kept by the round and the order's number, with the round's seats
  const made = (index, id) => { const m = w.ARENA_ORDER_MADE = w.ARENA_ORDER_MADE || {}; const r = m[R + ':' + index] = m[R + ':' + index] || { entries: [], nodes: [] };
    r.entries.push(id); r.nodes = NODES.slice(); };
  // what the join does when the seats took the order: ARENA_PICKED under the order's number, and the join no longer 'joining'
  const seated = (id) => { w.ARENA_PICKED = { round: R, entryIdHex: id, pick: 1, state: 'placed', orderIndex: Number(w.ARENA_PICK_CHOSEN.orderIndex) || 0 }; w.ARENA_JOIN.state = 'picked'; };
  return { w, joins, looked, made, seated, skip: (ms) => { off += ms; } };
}
const req = { kind: 'order', round: R, side: 1, price: 50, size: 2, expiry: 0, costSats: 100 };
const settle = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ pending: true }), ms))]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (x) => JSON.parse(JSON.stringify(x));

test('#5979 the order\'s join seats its entry at 185 s -> the order is ok, with that entry', async () => {
  const { w, joins, made, seated, skip } = acts();
  const p = w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 });
  await wait(100);
  assert.equal(joins.length, 1);
  made(0, E1);
  skip(185000);                 // the fixed 180 s have passed; the join it started is still going
  await wait(600);
  seated(E1);                   // the join's own result: the seats took the order
  const r = await settle(p, 3000);
  assert.deepEqual(plain(r), { ok: true, result: { entry: E1 } });
});

test('#5979 the join still going at the round\'s close, its entry held by the seats -> ok with that entry (the #5858 look, given for orders)', async () => {
  const { w, made, looked, skip } = acts({ closeInMs: 200000, held: [E1] });
  const p = w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 });
  await wait(100);
  made(0, E1);
  skip(185000);
  await wait(400);
  skip(20000);                  // the round's close has passed, the join still says nothing
  const r = await settle(p, 3000);
  assert.deepEqual(plain(r), { ok: true, result: { entry: E1 } });
  assert.deepEqual(plain(looked[0]), { entryIds: [E1], nodes: NODES });
});

test('#5979 the join still going at the round\'s close, nothing held -> "no seat took the entry", by the close and not later', async () => {
  const { w, made, skip } = acts({ closeInMs: 200000 });
  const p = w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 });
  await wait(100);
  made(0, E1);
  skip(185000);
  await wait(400);
  assert.deepEqual(plain(await settle(p, 300)), { pending: true }, 'waited while the join was going and the round open');
  skip(20000);
  assert.deepEqual(plain(await settle(p, 3000)), { ok: false, why: 'no seat took the entry in 180 s' });
});

test('#5979 the join already over at 180 s -> said at once, and an earlier order\'s seated entry is not reported for this one', async () => {
  const { w, made, skip } = acts({ held: [E0] });
  const p = w.ARENA_CONFIRM_ACTS.order(req, { game: G, index: 0 });
  await wait(100);
  made(1, E0);                  // another order's number
  w.ARENA_JOIN.state = 'refused';
  skip(185000);
  assert.deepEqual(plain(await settle(p, 3000)), { ok: false, why: 'no seat took the entry in 180 s' });
});

test('#5979 the order join keeps its entry by the round and the order\'s number before it goes out', () => {
  const at = PAGE.indexOf('const made = window.ARENA_ORDER_MADE');
  assert.ok(at > 0, 'the order join keeps its entries for the confirmation');
  const near = PAGE.slice(at, at + 400);
  assert.match(near, /named\.roundIdHex \+ ':' \+ \(Number\(chosen\.orderIndex\) \|\| 0\)/);
  assert.ok(at < PAGE.indexOf('sent = await ARENACLIENT.submitPick({ entry, stakeLock', at), 'kept before the entry is sent');
});
