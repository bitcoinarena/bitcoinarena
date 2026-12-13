// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4890: the attested sweep (server.js, every 5 s) remembered each open round's market deadline in a Map capped at 8,192, the
// oldest dropped first. A seat holds more open attested rounds than that, so every sweep walked them in the same order and found none
// remembered: each round's row read and its contract decoded again every 5 s - ~44 % of seat 2's allocations (heap sampling,
// 2026-12-13). SAFE: an answer is kept while its round is open in the sweep, and only then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveMemo } from '../src/live-memo.js';

test('the sweep reads each open round once, whatever their number; a round no longer open is forgotten', () => {
  const memo = new LiveMemo();
  let made = 0;
  const open = new Set(Array.from({ length: 20000 }, (_, i) => `r${i}`));
  for (let sweep = 0; sweep < 3; sweep++) { memo.keep(open); for (const k of open) memo.of(k, () => { made++; return 1; }); }
  assert.equal(made, 20000, `the rounds were read ${made} times over three sweeps`);
  open.delete('r0'); memo.keep(open);
  assert.equal(memo.size, 19999);
});
