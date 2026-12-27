// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CENSUS KEY WORKER THAT GIVES NO ANSWER (kanban #6961): censusKeyInWorker heard a message and an error only. A worker that ended without either, or never answered, left
// its caller waiting for ever, and a run's pass keeps every later one out while it waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { censusKeyInWorker } from '../src/census-key-work.js';

const job = { kind: 'frostShare', commitments: [{}] };   // answered at once, with a reason
const script = (text) => new URL(`data:text/javascript,${encodeURIComponent(text)}`);
/** `run` with `seen` handed each worker censusKeyInWorker makes, as it starts to listen to it. */
async function watching(seen, run) {
  const once = Worker.prototype.once;
  Worker.prototype.once = function (event, f) { if (event === 'message') seen(this); return once.call(this, event, f); };
  try { return await run(); } finally { delete Worker.prototype.once; }
}

test('#6961 a job is answered as before', { timeout: 20000 }, async () => {
  assert.match((await censusKeyInWorker(job)).why, /does not name every signer/);
});

test('#6961 a worker ended before it answers fails the job', { timeout: 20000 }, async () => {
  await watching((w) => w.terminate(), () => assert.rejects(censusKeyInWorker(job), /ended with [01] before answering/));   // 0 where it is ended before it ran
});

test('#6961 a worker that ends by itself without an answer fails the job', { timeout: 20000 }, async () => {
  await assert.rejects(censusKeyInWorker(job, { script: script('') }), /ended with 0 before answering/);
});

test('#6961 a worker that throws fails the job with what it threw', { timeout: 20000 }, async () => {
  await assert.rejects(censusKeyInWorker(job, { script: script('throw new Error("broken")') }), /broken/);
});

test('#6961 a worker that never answers fails the job at its limit, and is ended', { timeout: 20000 }, async () => {
  let worker = null, gone = null;
  await watching((w) => { worker = w; gone = new Promise((ok) => w.on('exit', ok)); },
    () => assert.rejects(censusKeyInWorker(job, { script: script('setInterval(() => {}, 1000)'), limitMs: 500 }), /gave no answer in 0\.5 s/));
  await gone; assert.equal(worker.threadId, -1);
});
