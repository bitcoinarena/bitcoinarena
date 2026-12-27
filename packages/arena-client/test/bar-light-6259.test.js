// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259 (measured on a test network 12-23, 500 KB/s and 150 ms: a tile stood 8.9 s with a still bar, Next Block's loading screen 4.5 s at 0 MB): every bar a player
// waits on has a light running along it, also when its share stands still or is 0. The openings' pictures are the proof; this holds the rules in the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BARS = ['#arena-games .arena-tile-busy .arena-tile-bar', '#arena-load .arena-load-bar', '.arena-wait .t'];

test('#6259 the tile\'s bar while busy, the loading screen\'s and the wait bar under a header each carry a running light over the whole track', () => {
  const rule = PAGE.split('\n').find((l) => l.includes('animation: arena-bar-light'));
  assert.ok(rule, 'a bar that holds its place stands still');
  for (const bar of BARS) assert.ok(rule.includes(bar + '::after'), bar);
  assert.match(rule, /position: absolute; top: 0; right: 0; bottom: 0; left: 0;/);
  assert.match(rule, /animation: arena-bar-light 1\.2s linear infinite;/);
  assert.match(PAGE, /@keyframes arena-bar-light \{ from \{ transform: translateX\(-100%\); \} to \{ transform: translateX\(100%\); \} \}/);
  assert.ok(PAGE.includes(BARS.join(', ') + ' { position: relative; }'));
});
