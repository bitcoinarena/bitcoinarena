// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUNDS OF A GAME PLAYED AT ITS NODES AS ARENA CARDS (kanban #4531, the owner 2026-12-13 21:24Z on his phone, Orange Pill Run at seat5:
// one grey chip "Round 0de34812 · free · Play", "geht noch nicht"): each open round is a card - its name, free or its stake, when its entry
// closes - with a clear orange "Join" button; the whole card joins too; the join's progress is said on the card that was tapped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const TEXT = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const LOBBY = TEXT.slice(TEXT.indexOf('    function hostedGameLobby(game) {'), TEXT.indexOf('    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));

test('#4531 a hosted round is a card with its name, its price, its close and a Join button', () => {
  assert.match(LOBBY, /card\.className = 'arena-hosted-card'/);
  assert.match(LOBBY, /join\.className = 'arena-hosted-join-btn'; join\.textContent = 'Join'/);
  assert.match(LOBBY, /closes in /);
  assert.doesNotMatch(LOBBY, /' · Play'/, 'no grey chip with "· Play" any more');
  assert.match(LOBBY, /card\.onclick = go; join\.onclick = \(e\) => \{ e\.stopPropagation\(\); go\(\); \};/);
  // the styles exist: an Arena card, an orange Join
  assert.match(TEXT, /#arena-hosted-rows \.arena-hosted-card \{[^}]*border-radius: 16px/);
  assert.match(TEXT, /#arena-hosted-rows \.arena-hosted-join-btn \{[^}]*background: #f7931a/);
});
