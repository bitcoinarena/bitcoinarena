// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET ROUND NEVER FALLS THROUGH TO THE NEXT WINDOW AFTER ITS SATS MOVE (kanban #4014):
// #2909 joinAfterMove moved the stake from another federation (~20 s) and then joined "the tapped
// round while its lead holds, else the soonest round of the same game, stake and federation". For a
// prediction market (e.g. BTC Up or Down), the next round is a different window with a different
// price to beat. If the tapped window closed while the sats moved, joinAfterMove must refuse cleanly
// without joining the next window; non-market games keep #2909's fall-through.
// 2.0 (kanban #5109): 2.0 has no #2909 joinAfterMove (a paid tap does not move sats between federations and then join), so the
// 1.9 file's six joinAfterMove cases do not apply here; the missed-close retry they share with 2.0 is checked below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#4014: missed-close retry (moveOnIfMissed / thisJoin.missed) also never retargets a market round, and refusedWords keeps the message', () => {
  assert.match(PAGE, /thisJoin\.missed = !h2hHere && !marketMissed;/, 'joinTheRoundIfOneWasNamed never sets missed=true for a market round');
  const mAt = PAGE.indexOf('const moveOnIfMissed = () => {');
  assert.ok(mAt > 0);
  const mBlock = PAGE.slice(mAt, PAGE.indexOf('};', mAt) + 2);
  assert.match(mBlock, /r\.raw && \(r\.raw\.market \|\| r\.raw\.marketLike\)/, 'moveOnIfMissed refuses to retarget market rows');
  const rAt = PAGE.indexOf('const refusedWords = (why) => {');
  assert.ok(rAt > 0);
  const rBlock = PAGE.slice(rAt, PAGE.indexOf('window.ARENA_ORDER_WORDS = refusedWords;', rAt));
  assert.match(rBlock, /the window closed /i, 'refusedWords passes the window-closed message through verbatim');
});
