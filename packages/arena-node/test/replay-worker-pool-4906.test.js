// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Persistent replay.js worker pool tests: fresh VM isolate per signed replay + warm cache speedup (kanban #4906).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { replayInWorker, closeReplayWorkers } from '../src/replay.js';

const STATEFUL_CORE_SRC = `
let calls = 0;
export const CORE = {
  name: 'stateful-test',
  RUN_TICKS: 10,
  INPUT_WORDS: 5,
  start(seed) {
    calls += 1;
    return { calls, seed, ticks: 0 };
  },
  eventsOf() {
    return { before() {} };
  },
  step(st) {
    st.ticks += 1;
  },
  stateHash(st) {
    return String(st.calls).padStart(64, '0');
  },
  result(st) {
    return { score: st.calls * 100 + st.ticks, finishTick: st.ticks };
  },
};
`;

function makeCore(dir, name, src) {
  const file = join(dir, name);
  writeFileSync(file, src, 'utf8');
  const hash = createHash('sha256').update(src, 'utf8').digest('hex');
  return { url: pathToFileURL(file).href, hash, name };
}

function makeTranscript(ticksCount) {
  return {
    ticks: Array.from({ length: ticksCount }, (_, tick) => ({ tick, words: [0, 0, 0, 0, 0] })),
    liquidations: [],
    loads: [],
    samples: [],
    tapes: [],
  };
}

test('#4906 persistent replay workers keep fresh VM isolate per signed replay (zero cross-replay state leak)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-4906-'));
  try {
    const core = makeCore(dir, 'stateful-core.js', STATEFUL_CORE_SRC);
    const transcript = makeTranscript(5);
    const entry = { joinTick: 0 };

    const t0 = performance.now();
    const r1 = await replayInWorker(transcript, entry, { core, seedWord: 42 });
    const coldMs = performance.now() - t0;

    const t1 = performance.now();
    const r2 = await replayInWorker(transcript, entry, { core, seedWord: 42 });
    const r3 = await replayInWorker(transcript, entry, { core, seedWord: 42 });
    const warmAvgMs = (performance.now() - t1) / 2;

    assert.equal(r1.ok, true, r1.why);
    assert.equal(r2.ok, true, r2.why);
    assert.equal(r3.ok, true, r3.why);

    // Every replay MUST see calls === 1 -> score === 105, never 205 or 305.
    assert.equal(r1.score, 105, 'replay 1 must see fresh module state');
    assert.equal(r2.score, 105, 'replay 2 must see fresh module state (no leaked state)');
    assert.equal(r3.score, 105, 'replay 3 must see fresh module state (no leaked state)');
    assert.deepEqual(r2, r1);
    assert.deepEqual(r3, r1);
    console.log(`#4906 replayInWorker timing: cold=${coldMs.toFixed(1)} ms, warmAvg=${warmAvgMs.toFixed(1)} ms (${(coldMs / Math.max(1, warmAvgMs)).toFixed(1)}x)`);
  } finally {
    await closeReplayWorkers();
    rmSync(dir, { recursive: true, force: true });
  }
});
