// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5131 (2026-12-16 ~03:00Z): RPS v18 (94b9c775) and Up or Down v30 (39c0c47a) went on chain with a frozen client library that lacks the
// #5124 testnet key-2 rule - their hosted client drops its own game ("no seat of the round serves the game the handoff names"), so neither
// can be played. Until v19/v31 are live the page leaves those two games out: no tile, no count, no round chosen, no frame - RPS plays v17
// and Up or Down v29 as before. A small constant, dropped once the rebuilt versions are live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const RPS18 = '94b9c7751333c2e5642d3602dac82d147934e5cf1e1d61a4c944c2f33e13c6cd';
const UD30 = '39c0c47a5b4ae803c4316d1199ffde6ca529fc813aa97f93897c4b7b4951053b';
const NB14 = 'bf570d520ac0258143365f71c16be0ae4e15083c30584004d67175c731a38dc6';   // kanban #6051

test('#5131 the page names the versions it leaves out in one constant', () => {
  const m = /window\.ARENA_DENIED_GAMES = new Set\(\[([^\]]*)\]\);/.exec(PAGE);
  assert.ok(m);
  const ids = m[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
  assert.deepEqual(ids.sort(), [RPS18, UD30, NB14].sort());
});

test('#5131 every games read and the rounds listed leave them out', () => {
  const calls = PAGE.match(/ARENACLIENT\.fetchGames\(\{[^}]*\}\)/g) || [];
  assert.equal(calls.length, 3);   // the third: a round's own address asks its seats (#7779)
  for (const c of calls) assert.ok(PAGE.includes('window.ARENA_KEEP_GAMES(' + c + ')') || PAGE.includes('await window.ARENA_KEEP_GAMES(' + c + ')') , c);
  assert.match(PAGE, /window\.ARENA_LOBBY_ROWS = \[\.\.\.mine, \.\.\.theirs\]\.filter\(\(r\) => !window\.ARENA_ROW_ALLOWED \|\| window\.ARENA_ROW_ALLOWED\(r\)\);/);
  const from = PAGE.indexOf('window.ARENA_DENIED_GAMES = ');
  const code = PAGE.slice(from, PAGE.indexOf('// end kanban #5131', from));
  const win = {}; vm.runInNewContext(code, { window: win, Set, String, Promise, ARENACLIENT: { toHex: (b) => b } });
  return win.ARENA_KEEP_GAMES(Promise.resolve({ games: [{ id: RPS18 }, { id: 'f73fa0eb' }, { id: UD30.toUpperCase() }] })).then((got) => {
    assert.deepEqual(got.games.map((g) => g.id), ['f73fa0eb']);
    assert.equal(win.ARENA_ROW_ALLOWED({ contract: { gameId: RPS18 } }), false);
    assert.equal(win.ARENA_ROW_ALLOWED({ contract: { gameId: 'f73fa0eb' } }), true);
    assert.equal(win.ARENA_ROW_ALLOWED({ raw: { contract: { gameId: UD30 } } }), false);
  });
});
