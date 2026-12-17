// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5127 (Chrome against live, page b9j, 2026-12-16 08:36Z, RPS 100 sat): tile 0 s -> cards 3.2 s -> Play 3.3 s -> committee drawn 6.0 s
// (3.6 s of this client's draw) -> at the hoster 6.4 s -> game 10.0 s. The draw is read-only and kept per round id (ROUND_PREP), so it is made
// while the player is still on the games screen: the soonest paid round of each hosted game and stake with a minute left, at most 6, one at a
// time. Nothing of a round changes: no entry, no lock, no choice - the tap picks as before and finds the draw made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5127 the games screen draws the committee of each hosted game\'s next paid round, read only, at most 6', async () => {
  const from = PAGE.indexOf('// THE COMMITTEE DRAWN ON THE GAMES SCREEN');
  assert.ok(from > 0);
  const code = PAGE.slice(from, PAGE.indexOf('// end kanban #5127', from));
  assert.doesNotMatch(code, /ARENA_LOBBY_ACT|ARENA_ENTRY|join\(|ARENA_PAID_PICK/, 'no entry, no join, no pick');
  const now = 1_000_000;
  const row = (id, g, stake, closeIn, extra = {}) => ({ id, joinable: true, free: stake === 0, entryCloseMs: now + closeIn, contract: { gameId: g, stakeMsat: BigInt(stake * 1000) }, ...extra });
  const rows = [row('r1', 'rps', 100, 300000), row('r2', 'rps', 100, 200000), row('r3', 'rps', 0, 200000), row('r4', 'ud', 100, 30000), row('r5', 'ud', 100, 400000), row('r6', 'rps', 100, 100000, { joinable: false })];
  for (let i = 0; i < 10; i++) rows.push(row('x' + i, 'g' + i, 100, 500000));
  const drawn = [];
  const win = { ARENA_LOBBY_ROWS: rows, ARENA_HOSTED_COMMITTEE: async (id) => { drawn.push(id); return []; }, ARENA_ROW_NODES: () => ['n'], ARENA_HOSTED: true };
  const ctx = { window: win, Date: { now: () => now }, Number, Map, Set, Promise, BigInt, String, setInterval: () => 0, console,
    rowHosted: () => true, ARENACLIENT: { toHex: (x) => x, lobbyStakeSats: (r) => Number(r.contract.stakeMsat / 1000n) } };
  vm.runInNewContext(code, ctx);
  await win.ARENA_WARM_CHOOSER();
  assert.deepEqual(drawn.slice(0, 2), ['r2', 'r5']);
  assert.ok(!drawn.includes('r3') && !drawn.includes('r4') && !drawn.includes('r6'));
  assert.equal(drawn.length, 6);
  await win.ARENA_WARM_CHOOSER();
  assert.equal(drawn.length, 6, 'a round is drawn once; 6 in all');
});
