// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5130 (WebKit on a phone, b9e live 2026-12-15 18:49Z): Bitcoin Up or Down tapped, no round of it open to join - after 20 s the game's page
// was drawn with its title and nothing under it, for all 240 s watched. The page drew its cards only when the kinds' key changed from the last
// drawn one, which started as '' - the key of no kinds - so "no round open" was never said. Its first paint now always draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5130 a hosted game with no round open says so on its first paint', () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  const body = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  assert.match(body, /let shown = null, tapped = null, autoDone = false;/);
  assert.match(body, /if \(key !== shown\) \{/);
  assert.match(body, /if \(!kinds\.length\) \{ const p = document\.createElement\('p'\); p\.textContent = 'No round of this game is open right now\. A new one opens shortly\.'; rows\.append\(p\); \}/);
});
