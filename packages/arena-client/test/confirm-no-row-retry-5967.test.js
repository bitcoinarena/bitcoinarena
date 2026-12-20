// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CONFIRMED ORDER REFUSED BY ONE LOBBY PAINT (kanban #5967, daily play test 2026-12-20, Up or Down e7ca9586, window 05:00-05:15Z): at 05:03:12Z
// player A's confirmed order was answered "that round is no longer open" (the lobby join's 'no-row': no joinable row for the round in that
// paint) 12 minutes before the close, while the same page painted the market again 3 s later. The game asks once, so A was left out of the
// round. The confirmation (confirmJoin in index.html) now looks for the row again each second for a bounded time while the round's close is
// still ahead; a round whose close has passed, and any other refusal, are said at once as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32), E1 = 'e1'.repeat(32);
const NO_ROW = 'that round is no longer open';

// the confirmation acts (from their comment to openMoney), run as confirm-own-entry-5858.test.js runs them; the lobby's join is the test's:
// it answers false with the 'no-row' code for its first `missing` calls (the round not joinable in those paints), then true
function acts({ missing = 0, code = 'no-row', closeInMs = 600000 } = {}) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  let off = 0;
  const RealDate = Date;
  class FakeDate extends RealDate { static now() { return RealDate.now() + off; } }
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joins = [];
  const rows = [{ id: R, joinable: false, stakeSats: 100, entryCloseMs: RealDate.now() + closeInMs }];
  Object.assign(w, {
    location: loc, URLSearchParams, Date: FakeDate, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 51 },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ACT = { join: (id) => {
        joins.push({ id, at: RealDate.now() });
        if (joins.length <= missing) { w.ARENA_JOIN_ANSWER = { ok: false, why: code === 'no-row' ? NO_ROW : 'too late for this round', code, round: id }; return false; }
        w.ARENA_JOIN_ANSWER = { ok: true, why: 'hosted-look', code: 'hosted-look', round: id };
        setTimeout(() => { w.ARENA_STAKE_DONE = { round: id, ok: true, entry: E1 }; }, 20);
        return true;
      } };
      w.ARENA_LOBBY_ROWS = rows;
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  // the lobby frames the hosted game already (kanban #5126), as in the play test: confirmLobbyFor finds it open and goes on at once
  w.showTheLobbyIfOneWasNamed();
  return { w, joins, skip: (ms) => { off += ms; } };
}
const req = { kind: 'stake', round: R, stake: 100, session: '11'.repeat(32) };
const settle = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ pending: true }), ms))]);
const plain = (x) => JSON.parse(JSON.stringify(x));

test('#5967 a round missing from two lobby paints, its close 12 min ahead -> looked for again and entered', async () => {
  const { w, joins } = acts({ missing: 2 });
  const r = await settle(w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 }), 8000);
  assert.deepEqual(plain(r), { ok: true, result: { entry: E1 } });
  assert.equal(joins.length, 3);
  assert.ok(joins[2].at - joins[0].at >= 1500, 'the looks are a second apart, not a busy loop');
});

test('#5967 the row never comes back -> refused by name after the bounded wait, not at once and not forever', async () => {
  const { w, joins, skip } = acts({ missing: Infinity });
  const p = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await new Promise((r) => setTimeout(r, 1300));
  assert.ok(joins.length >= 2, 'looked again');
  skip(21000);
  const r = await settle(p, 4000);
  assert.deepEqual(plain(r), { ok: false, why: NO_ROW });
});

test('#5967 a round whose close has passed -> refused at once, one look', async () => {
  const { w, joins } = acts({ missing: Infinity, closeInMs: 1000 });
  const r = await settle(w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 }), 500);
  assert.deepEqual(plain(r), { ok: false, why: NO_ROW });
  assert.equal(joins.length, 1);
});

test('#5967 another refusal (too late) -> said at once, not looked for again', async () => {
  const { w, joins } = acts({ missing: Infinity, code: 'too-late' });
  const r = await settle(w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 }), 500);
  assert.deepEqual(plain(r), { ok: false, why: 'too late for this round' });
  assert.equal(joins.length, 1);
});
