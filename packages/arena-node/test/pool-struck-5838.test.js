// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5838: A STORE CORE STRUCK ONCE AT ITS REPLAY LIMIT SPUN AGAIN ON EVERY LATER JOB. The pool (kanban #3578) remembered a core
// whose replay did not stop, but still ran its later jobs one at a time, each up to CALL_MS (120 s) of one CPU before it was struck
// again. Now a struck core's waiting and later jobs are answered "not ok" at once; other cores are untouched.
// The core really spins (word 4242); CALL_MS is 2 s here (core-sandbox.js ARENA_CALL_MS, kanban #5405), not 120 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ReplayPool, STRUCK_WHY } from '../src/pool.js';

const DIR = mkdtempSync(join(tmpdir(), 'pool-struck-5838-'));
const coreSrc = (step) => `export const CORE = Object.freeze({
  name: 'tick', RUN_TICKS: 10, INPUT_WORDS: 5,
  start: (seed) => ({ seed, t: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }),
  step(st, w) { ${step} st.t++; },
  stateHash: (st) => String(st.t),
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
});
`;
const CALL_MS = 2000;
process.env.ARENA_CALL_MS = String(CALL_MS);   // read by the replay worker each job starts
// word 4242 spins this core's replay until CALL_MS ends it
const STRIKES = coreSrc('if (w[0] === 4242) { let i = 1; while (i > 0) i++; }');
const FAIR = coreSrc('');
const coreOf = (src, n) => { const f = join(DIR, `core-${n}.mjs`); writeFileSync(f, src);
  return { name: `g${n}`, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(f).href, runTicks: 10 }; };
const job = (core, key, word) => ({ key, core, objected: false, transcript: { ticks: Array.from({ length: 3 }, (_, i) => ({ tick: i, words: [word, 0, 0, 0, 0] })) },
  entry: { joinTick: 0 }, options: { seedWord: 7 } });

test('#5838: a struck core\'s later job is answered at once, not run; another core is untouched', { timeout: 60000 }, async () => {
  const pool = new ReplayPool();
  const bad = coreOf(STRIKES, 1), fair = coreOf(FAIR, 2);
  // a fair run of the same core replays before any strike (the core itself loads and runs)
  const before = await pool.submit(job(bad, 'bad:before', 1));
  assert.equal(before.ok, true, before.why);
  const struck = await pool.submit(job(bad, 'bad:strike', 4242));
  console.log('  #5838 strike:', JSON.stringify(struck).slice(0, 200));
  assert.equal(struck.ok, false);
  assert.match(struck.why, /did not stop within \d+ ms/);
  assert.equal(pool.struck.has(bad.hash), true, 'the core was not struck');
  const t0 = Date.now();
  const later = await pool.submit(job(bad, 'bad:later', 1));
  const ms = Date.now() - t0;
  console.log(`  #5838 later job of the struck core: ${ms} ms, ${JSON.stringify(later).slice(0, 200)}`);
  assert.ok(ms < 2000, `the struck core's later job took ${ms} ms`);
  assert.equal(later.ok, false, 'the struck core was run again');
  assert.equal(later.why, STRUCK_WHY);
  assert.equal(pool.order.includes('bad:later'), false, 'the struck core\'s later job was started on a worker');
  const other = await pool.submit(job(fair, 'fair:run', 1));
  assert.equal(other.ok, true, other.why);
  // unstrike (the core loaded again): it runs again
  assert.equal(pool.unstrike(bad.hash), true);
  const again = await pool.submit(job(bad, 'bad:again', 1));
  assert.equal(again.ok, true, again.why);
  await new Promise((r) => setImmediate(r));   // the pool lets go of a run just after its answer
  assert.equal(pool.running, 0);
});

test('#5838: jobs of a core waiting when it is struck are answered at once', { timeout: 60000 }, async () => {
  const pool = new ReplayPool();   // one worker: the others wait behind the striking job
  const bad = coreOf(STRIKES, 3), fair = coreOf(FAIR, 4);
  const first = pool.submit(job(bad, 'bad:strike', 4242));
  const waiting = [pool.submit(job(bad, 'bad:w1', 1)), pool.submit({ ...job(bad, 'bad:w2', 1), objected: true })];
  const other = pool.submit(job(fair, 'fair:run', 1));
  assert.equal((await first).ok, false);
  for (const w of await Promise.all(waiting)) assert.deepEqual(w, { ok: false, why: STRUCK_WHY });
  assert.equal(pool.order.includes('bad:w1') || pool.order.includes('bad:w2'), false, 'a waiting job of the struck core was run');
  const o = await other;
  assert.equal(o.ok, true, o.why);
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.waiting, 0);
  assert.equal(pool.running, 0);
});
