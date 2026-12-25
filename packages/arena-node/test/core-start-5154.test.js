// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5154: EVERY CALL THE NODE SIGNS ON STARTS A CORE THREAD OF ITS OWN (core-sandbox.js loadCore), so what one start costs is paid by
// each close replay and each head-to-head decide. The backlog run measured ~470 ms for one truck start (#5138, a loaded laptop); measured
// again on a loaded test machine it was ~25 ms to a loaded thread and 34-40 ms for a whole one-tick replay on a fresh thread. This bounds a
// signed call on a fresh truck thread (median of 7, the plain core and the version-40 count) against a bare worker thread started and ended
// in turn with it, on the same machine: ~4 of them (measured 3.6-4.3, at full speed and on half a core), so a start that grows back toward
// the 470 ms is seen here and not on a seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { loadCore, coreFiles } from '../src/core-sandbox.js';
import { TRUCK } from '../../nextblock/plugin/truck-cores.js';

const BOUND_BARE = 10;
const IN = { seedWord: 1, config: {}, runTicks: 1, start: 0, words: [], events: {}, marks: [], pictures: [] };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const bareWorker = async () => { const t0 = performance.now(); await once(new Worker('', { eval: true }), 'exit'); return performance.now() - t0; };

for (const v40 of [false, true]) {
  test(`one signed call on a fresh truck thread costs less than ${BOUND_BARE} bare worker starts (median of 7${v40 ? ', version-40 count' : ''})`, async () => {
    const s = loadCore(coreFiles(TRUCK), { v40 });
    try {
      s.call('replay', IN);   // the first, as any later one: a fresh thread (not kept)
      const ms = [], bare = [];
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now();
        s.call('replay', IN);
        ms.push(performance.now() - t0);
        bare.push(await bareWorker());
      }
      const m = median(ms), b = median(bare);
      assert.ok(m < BOUND_BARE * b, `a signed call on a fresh truck thread took ${Math.round(m)} ms, a bare worker ${Math.round(b)} ms (medians; ${ms.map(Math.round).join(' ')})`);
      // each call had a thread of its own, ended after it
      assert.equal(s.lastEnd().exited, true);
    } finally { s.end(); }
  });
}
