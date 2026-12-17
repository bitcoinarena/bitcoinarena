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
import { replayInWorker, closeReplayWorkers, idleReplayWorkerCount } from '../src/replay.js';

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

// OWNER RULING 2026-12-16 (#4906): no per-worker rejected-core cache. A core refused in a pooled worker (here: its file does not
// match its hash) must not stay refused for later replays - the next replay, with the file right again, is ok.
test('#4906 a refused core is not kept in a pooled worker: the worker is retired, the next replay loads the core again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-4906-refused-'));
  try {
    const good = makeCore(dir, 'core.js', STATEFUL_CORE_SRC);
    const transcript = makeTranscript(5);
    const entry = { joinTick: 0 };
    // warm one worker with an ok replay of another core
    const other = makeCore(dir, 'other.js', STATEFUL_CORE_SRC.replace("'stateful-test'", "'stateful-other'"));
    const w = await replayInWorker(transcript, entry, { core: other, seedWord: 1 });
    assert.equal(w.ok, true, w.why);
    assert.equal(idleReplayWorkerCount(), 1, 'an ok replay leaves its worker warm');
    // the same url and hash, but the file on disk is not the core the hash names: refused
    writeFileSync(join(dir, 'core.js'), STATEFUL_CORE_SRC.replace('calls += 1', 'calls += 2'), 'utf8');
    const bad = await replayInWorker(transcript, entry, { core: good, seedWord: 42 });
    assert.equal(bad.ok, false, 'a core whose file does not match its hash is refused');
    assert.equal(idleReplayWorkerCount(), 0, 'the worker that refused a core is not kept');
    // the file is right again: the refusal is not remembered anywhere
    writeFileSync(join(dir, 'core.js'), STATEFUL_CORE_SRC, 'utf8');
    const again = await replayInWorker(transcript, entry, { core: good, seedWord: 42 });
    assert.equal(again.ok, true, again.why);
    assert.equal(again.score, 105);
    assert.equal(idleReplayWorkerCount(), 1);
  } finally {
    await closeReplayWorkers();
    rmSync(dir, { recursive: true, force: true });
  }
});
