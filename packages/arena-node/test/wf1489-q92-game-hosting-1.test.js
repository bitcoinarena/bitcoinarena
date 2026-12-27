// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 game-hosting 1 (find only): THE #3578 FIX NEVER REACHED THE 1.9 RELEASE. Kanban #3578 (one store game's replay that does
// not stop holds the seat's only replay worker 120 s, every other game's closes wait behind it) is marked done: PR #56 (50bb80e1f,
// replay lanes per core hash in pool.js) was merged into main on 2026-11-24 and ported to 2.0, but release v2026.1.9.31 (9481286c8,
// what the nodes install) carries the old pool.js: one FIFO lane, workers 1, CALL_MS 120 s. This is the #3578 test, unchanged in
// substance, run against the release: safe behaviour - one game's replay that does not stop does not hold another game's close.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ReplayPool } from '../src/pool.js';
import { trialRun } from '../src/plugin-trial.js';
import { scanSource } from '../src/plugin-check.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

// kanban #5405: the spinning replay is ended at a CALL_MS of 20 s (core-sandbox.js ARENA_CALL_MS), not 120 s; the other game's
// close must still answer well inside it, so a pool that holds it until the spin ends fails
const CALL_MS = 20000;
const DIR = mkdtempSync(join(tmpdir(), 'audit-hosting-q92-1-'));
const coreSrc = (step) => `export const CORE = Object.freeze({
  name: 'tick', RUN_TICKS: 10, INPUT_WORDS: 5,
  start: (seed) => ({ seed, t: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }),
  step(st, w) { ${step} st.t++; },
  stateHash: (st) => String(st.t),
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
});
`;
const SPIN = coreSrc('if (w[0] === 4242) { let i = 1; while (i > 0) i++; }');   // the developer's own run carries word 4242
const FAIR = coreSrc('');
const coreOf = (src, n) => { const f = join(DIR, `core-${n}.mjs`); writeFileSync(f, src);
  return { name: `g${n}`, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(f).href, runTicks: 10 }; };
const job = (core, key, word) => ({ key, core, objected: false, transcript: { ticks: Array.from({ length: 3 }, (_, i) => ({ tick: i, words: [word, 0, 0, 0, 0] })) },
  entry: { joinTick: 0 }, options: { seedWord: 7 } });

test('q92-1: one hosted game\'s replay that does not stop does not hold another game\'s close for CALL_MS', { timeout: 60000 }, async () => {
  // the spinning game passes the store's scan and trial (no replay is run by the trial)
  assert.deepEqual(scanSource(SPIN), [], 'the scan finds nothing');
  const t = await askedAgain(() => trialRun(SPIN, { resultType: RESULT_TYPE.REPLAY, runTicksMax: 10 }));
  console.log('  q92-1 trial:', JSON.stringify(t));
  assert.equal(t.ok, true, `the trial passes it: ${t.why}`);
  process.env.ARENA_CALL_MS = String(CALL_MS);   // read by the replay worker each job starts
  const pool = new ReplayPool();   // what verify.js builds for a seat
  const t0 = Date.now();
  const spun = pool.submit(job(coreOf(SPIN, 1), 'evil:run', 4242));
  const fair = pool.submit(job(coreOf(FAIR, 2), 'nextblock:run', 1));
  const BOUND = CALL_MS - 5000;
  const first = await Promise.race([fair.then((a) => ({ fair: a })), new Promise((r) => setTimeout(() => r({ late: true }), BOUND))]);
  console.log(`  q92-1: after ${Date.now() - t0} ms: ${first.late ? 'the other game\'s close is still waiting behind the spinning replay' : `answered ${JSON.stringify(first.fair).slice(0, 120)}`}`);
  const late = !!first.late;
  // let both finish so the file ends cleanly (the spinning replay is ended at CALL_MS)
  const [a, b] = await Promise.all([spun.catch((e) => ({ why: e.message })), fair.catch((e) => ({ why: e.message }))]);
  console.log(`  q92-1: spinning replay ${JSON.stringify(a).slice(0, 160)}; other game's close answered after ${Date.now() - t0} ms (ok ${b.ok})`);
  assert.equal(late, false, `the other game's close waited more than ${BOUND} ms behind one spinning replay of a store game`);
  assert.equal(b.ok, true, b.why);
});
