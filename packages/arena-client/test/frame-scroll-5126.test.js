// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (owner playtest 2026-12-16: "In up down 31 kann man nicht scrollen"): Up or Down v31 framed in the lobby's tab could not be
// scrolled - its own page is a full-height column with body overflow hidden, made for a whole tab, and the frame was exactly the viewport,
// so on a phone (664 px inside the frame) "My orders" started below the screen and on a desktop window 85 px of the market were cut; a wheel
// or a swipe moved nothing. A market is now framed taller than the screen (at least MARKET_FRAME_MIN_PX) inside a wrapper of the lobby that
// scrolls; the game's own page is not changed (no new version).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5126 a framed market sits in a scrolling wrapper, taller than the screen', () => {
  assert.match(PAGE, /#arena-play-wrap \{ position: fixed; inset: 0; overflow-x: hidden; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; z-index: 2147482000; background: #0d1117; \}/);
  assert.match(PAGE, /#arena-play-wrap > #arena-play-frame \{ position: static; display: block; width: 100%; height: max\(100%, var\(--arena-market-frame, 1340px\)\); \}/);
  assert.match(PAGE, /@media \(min-width: 1040px\) \{ #arena-play-wrap \{ --arena-market-frame: 915px; \} \}/);
  const pf = PAGE.slice(PAGE.indexOf('const playFrame = (url, hoster, h) => {'), PAGE.indexOf('const gameOfHandoff = (h) =>'));
  assert.match(pf, /const wasWrap = document\.getElementById\('arena-play-wrap'\); if \(wasWrap\) wasWrap\.remove\(\);/);
  assert.match(pf, /const tall = frameScrollsOf\(h\);/);
  assert.match(pf, /if \(tall\) \{ wrap = document\.createElement\('div'\); wrap\.id = 'arena-play-wrap'; wrap\.appendChild\(f\); document\.body\.appendChild\(wrap\); \} else document\.body\.appendChild\(f\);/);
  assert.match(pf, /\(wrap \|\| f\)\.remove\(\);/);
  assert.doesNotMatch(pf, /document\.body\.appendChild\(f\);   \/\/ its window exists/, 'one append, through the wrapper or not');
  // only a market (resultType 2): RPS and the rest keep the exact-viewport frame
  assert.match(PAGE, /const frameScrollsOf = \(h\) => \{ const g = \(window\.ARENA_GAMES_FULL \|\| \[\]\)\.find\(\(x\) => x && String\(x\.id\)\.toLowerCase\(\) === String\(h\.game\)\.toLowerCase\(\)\); return !!\(g && g\.manifest && Number\(g\.manifest\.resultType\) === 2\); \};/);
});
