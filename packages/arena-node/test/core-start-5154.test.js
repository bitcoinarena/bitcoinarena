// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5154: EVERY CALL THE NODE SIGNS ON STARTS A CORE THREAD OF ITS OWN (core-sandbox.js loadCore), so what one start costs is paid by
// each close replay and each head-to-head decide. The backlog run measured ~470 ms for one truck start (#5138, a loaded laptop); measured
// again on a loaded test machine it was ~25 ms to a loaded thread and 34-40 ms for a whole one-tick replay on a fresh thread. This bounds a
// signed call on a fresh truck thread (median of 7, the plain core and the version-40 count) well below the 470 ms, with room for a busy
// machine, so a start that grows back toward it is seen here and not on a seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { loadCore, coreFiles } from '../src/core-sandbox.js';
import { TRUCK } from '../../nextblock/plugin/truck-cores.js';

const BOUND_MS = 200;
const IN = { seedWord: 1, config: {}, runTicks: 1, start: 0, words: [], events: {}, marks: [], pictures: [] };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

for (const v40 of [false, true]) {
  test(`one signed call on a fresh truck thread stays below ${BOUND_MS} ms (median of 7${v40 ? ', version-40 count' : ''})`, () => {
    const s = loadCore(coreFiles(TRUCK), { v40 });
    try {
      s.call('replay', IN);   // the first, as any later one: a fresh thread (not kept)
      const ms = [];
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now();
        s.call('replay', IN);
        ms.push(performance.now() - t0);
      }
      const m = median(ms);
      assert.ok(m < BOUND_MS, `a signed call on a fresh truck thread took ${Math.round(m)} ms (median; ${ms.map(Math.round).join(' ')})`);
      // each call had a thread of its own, ended after it
      assert.equal(s.lastEnd().exited, true);
    } finally { s.end(); }
  });
}
