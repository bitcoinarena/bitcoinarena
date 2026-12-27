// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5131 (Chrome live, page b9f, 2026-12-16 02:40Z): the RPS tile plays v18 (94b9c775, the 12-16 grid, framed in the lobby tab), but its
// 100 sat card joined the soonest round of any version of the family - a v17 round (f73fa0eb, 36 open beside 18 of v18 at seat 3) - and the
// tab went to the hoster instead of the frame. A kind's round is picked among the tile's own version first; the family's other versions only
// when the tile's has none of that kind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5131 a kind\'s round is picked among the tile\'s own version first', () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  const body = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  const m = /const pickOf = \(rows, stakeSats, older = false\) => \{([^\n]*)\};/.exec(body);
  assert.ok(m, 'one pick for the join and the warmed committee');
  assert.match(m[1], /ARENACLIENT\.toHex\(r\.contract\.gameId\) === id/);
  assert.match(m[1], /ARENACLIENT\.hostedPick\(own, \{ stakeSats, minLeftMs: minLeft, waiting, skip, \.\.\.meet \}\) \|\| ARENACLIENT\.hostedPick\(wide, \{ stakeSats, minLeftMs: minLeft, waiting, skip, \.\.\.meet \}\)/);   // kanban #6905: and the tables where one waits, or that are full   // kanban #5380: and the rounds where a player waits; #5381: and the rounds whose seats hold no day
  assert.match(body, /if \(!r\) r = pickOf\(openRows\(\), stakeSats, force\);/);   // kanban #6905: unless the table of the tap is kept
  assert.match(body, /const r = pickOf\(open, k\.stakeSats\);/);
  assert.doesNotMatch(body.replace(m[0], ''), /ARENACLIENT\.hostedPick\(/);
});
