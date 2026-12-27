// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTED LOBBY LISTS EVERY HOSTED VERSION OF ITS TILE (kanban #4885, measured 2026-12-13 15:3xZ): RPS v17 / Up or Down v29 / Orange Pill
// Run v3 on the seats while the day's rounds were v16 / v28 / v2 - the tile showed the newest version and its lobby kept that version's rounds
// alone: 54 open v16 rows held by the page, no Play.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#4885 the hosted lobby takes a row of any hosted version of the tile family', () => {
  const at = html.indexOf('function hostedGameLobby(game)');
  assert.ok(at > 0);
  const body = html.slice(at, html.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', at));   // kanban #5121b: the lobby's first part grew (no window for a day game or a market)
  assert.match(body, /const ids = new Set\(\[id, \.\.\.\(window\.ARENA_GAME_FAMILY \|\| \[\]\)\.map/);
  assert.match(body, /ids\.has\(ARENACLIENT\.toHex\(r\.contract\.gameId\)\) && \(ARENACLIENT\.toHex\(r\.contract\.gameId\) === id \|\| rowHosted\(r\)\)/);
  assert.ok(!/ARENACLIENT\.toHex\(r\.contract\.gameId\) === id && Number\(r\.entryCloseMs\)/.test(body), 'not the shown version alone');
});

test('#4885 Orange Pill Run reads every version\'s rounds like the other games', () => {
  assert.match(html, /const everyVersion = game\.name === 'nextblock' \|\| game\.name === 'rock-paper-scissors' \|\| game\.name === 'btc-updown-15m' \|\| game\.name === 'orange-pill-run';/);
});
