// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE rc3 HOSTED FLOW'S STAKE CONFIRMATION (kanban #4506, found by the rc3 smoke, #3896 comment 13915): index.html's confirmation acts, run in a
// stand-in window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);

// the confirmation acts (from their comment to openMoney), as the page has them
function acts({ lobbyOn }) {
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
    ARENACLIENT: { confirmOrderMost: () => 0 },
    openMoney: async () => ({ ok: true }),
    // the page's own lobby opener: it opens the lobby of the game the address names, and that lobby lists the round
    showTheLobbyIfOneWasNamed: async () => {
      const g = new URLSearchParams(loc.search).get('game');
      if (g !== lobbyOn) return false;
      w.ARENA_LOBBY_ROWS = [{ id: R, joinable: true }];
      w.ARENA_LOBBY_ACT = { join: (id) => { joined.push(id); setTimeout(() => { w.ARENA_STAKE_DONE = { round: id, ok: true, entry: 'ee'.repeat(32) }; }, 20); return true; } };
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, loc, joined };
}

test('#4506 (1) the confirmation window with no game open opens the round\'s game itself and makes the entry', async () => {
  const { w, loc, joined } = acts({ lobbyOn: G });
  assert.equal(w.ARENA_LOBBY_ACT, undefined);   // the login page's frame shows the chooser: no lobby
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: R, session: 'ab'.repeat(32), stake: 0 }, { round: R, game: G, index: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { ok: true, result: { entry: 'ee'.repeat(32) } });
  assert.deepEqual(joined, [R]);
  assert.equal(new URLSearchParams(loc.search).get('game'), G);
});

test('#4506 (1) a round no lobby lists is still refused in words, nothing joined', async () => {
  const { w, joined } = acts({ lobbyOn: 'ab'.repeat(32) });
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: R, session: 'ab'.repeat(32), stake: 0 }, { round: R, game: G, index: 0 });
  assert.equal(out.ok, false);
  assert.match(out.why, /could not start the entry/);
  assert.deepEqual(joined, []);
});
