// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5838: A STORE CORE STRUCK ONCE AT ITS REPLAY LIMIT SPUN AGAIN ON EVERY LATER JOB, each up to CALL_MS (120 s) of one CPU.
// Spec ruling (b), a local resource choice: later jobs of a struck core run under STRUCK_CALL_MS (a quarter of CALL_MS, 30 s), one at
// a time; a job that hits a limit is NO ANSWER (nothing signed, may be asked again), never a refusal; the strike lapses after 1 h
// or after 5 jobs of the core in a row that finished, and a new strike under the short limit renews it.
// CALL_MS is 4 s here (core-sandbox.js ARENA_CALL_MS, kanban #5405), so STRUCK_CALL_MS is 1 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const CALL = 4000;
process.env.ARENA_CALL_MS = String(CALL);   // set before core-sandbox.js loads (and read by every replay worker)
const { ReplayPool, STRIKE_LAPSE_MS, STRIKE_CLEAN_JOBS } = await import('../src/pool.js');
const { CALL_MS, STRUCK_CALL_MS } = await import('../src/core-sandbox.js');
const { resultFrom } = await import('../src/verdict.js');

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
// word 4242 spins this core's replay until a limit ends it; word 7 takes a few hundred ms (an honest slow replay, well under the 1 s short limit)
const SPIN = coreSrc('if (w[0] === 4242) { let i = 1; while (i > 0) i++; } if (w[0] === 7) { let i = 0; while (i < 1e8) i++; }');
const FAIR = coreSrc('');
let n = 0;
const coreOf = (src) => { const f = join(DIR, `core-${++n}.mjs`); const body = `${src}// ${n}\n`; writeFileSync(f, body);
  return { name: `g${n}`, hash: createHash('sha256').update(body).digest('hex'), url: pathToFileURL(f).href, runTicks: 10 }; };
const job = (core, key, word) => ({ key, core, objected: false, transcript: { ticks: Array.from({ length: 3 }, (_, i) => ({ tick: i, words: [word, 0, 0, 0, 0] })) },
  entry: { joinTick: 0 }, options: { seedWord: 7 } });
const timed = async (p) => { const t0 = Date.now(); const a = await p; return { a, ms: Date.now() - t0 }; };
const settle = () => new Promise((r) => setImmediate(r));
// what a seat signs for a struck answer (verify.js #sign -> resultFrom): nothing - refused at its first gate, "not ok", with the
// replay's own why; no outcome (no refusal, no VOID) is built from it
const signs = (answer) => { const r = resultFrom({ answer, contract: {}, entry: { joinTick: 0 }, transcript: null, entryId: new Uint8Array(32), nodePubkey: new Uint8Array(33) });
  return r.ok || r.why !== answer.why || 'outcome' in answer; };

test('#5838: the short limit is a quarter of CALL_MS (30 s of 120 s), scaled by ARENA_CALL_MS', () => {
  assert.equal(CALL_MS, CALL);
  assert.equal(STRUCK_CALL_MS, CALL / 4);
  assert.equal(Math.floor(120000 / 4), 30000);
});

test('#5838: struck at CALL_MS; later honest jobs replay under the short limit and are answered; a second spin costs the short limit; no answer is signed for a strike', { timeout: 60000 }, async () => {
  const pool = new ReplayPool();
  const bad = coreOf(SPIN), fair = coreOf(FAIR);
  const first = await timed(pool.submit(job(bad, 'bad:spin1', 4242)));
  console.log(`  #5838 first spin: ${first.ms} ms ${JSON.stringify(first.a).slice(0, 140)}`);
  assert.equal(first.a.ok, false);
  assert.match(first.a.why, new RegExp(`did not stop within ${CALL_MS} ms`));
  assert.ok(first.ms >= CALL_MS, `ended after ${first.ms} ms, before CALL_MS`);
  assert.equal(signs(first.a), false, 'a seat signed something for a replay struck at CALL_MS');
  assert.equal(pool.isStruck(bad.hash), true);
  // an honest job of the struck core (slow but under the short limit) replays and is signed
  const honest = await timed(pool.submit(job(bad, 'bad:honest', 7)));
  console.log(`  #5838 honest job of the struck core: ${honest.ms} ms ok ${honest.a.ok} ${honest.a.why || ''}`);
  assert.equal(honest.a.ok, true, honest.a.why);
  // what a seat signs: the replay's own outcome under the core's hash, as for any core
  assert.equal(honest.a.outcome, 'DELIVERED');
  assert.equal(honest.a.coreHash, bad.hash);
  // no wall-clock bound here: its time also holds the worker's start. That the short limit was in force is what the second spin's reason says
  assert.equal(pool.order.includes('bad:honest'), true);
  // a second spinning job is ended at the short limit, not CALL_MS, and is no answer either
  const second = await timed(pool.submit(job(bad, 'bad:spin2', 4242)));
  console.log(`  #5838 second spin: ${second.ms} ms ${JSON.stringify(second.a).slice(0, 140)}`);
  assert.equal(second.a.ok, false);
  assert.match(second.a.why, new RegExp(`did not stop within ${STRUCK_CALL_MS} ms`));
  assert.ok(second.ms < CALL_MS, `the second spin took ${second.ms} ms, not under CALL_MS ${CALL_MS}`);
  assert.equal(signs(second.a), false, 'a seat signed something for a replay struck at the short limit');
  assert.equal(pool.struck.get(bad.hash).clean, 0, 'the strike was not renewed');
  // another game is untouched
  const other = await pool.submit(job(fair, 'fair:run', 1));
  assert.equal(other.ok, true, other.why);
  await settle();
  assert.equal(pool.running, 0);
});

test('#5838: two jobs of a struck core never run at once, even with workers to spare', { timeout: 60000 }, async () => {
  const pool = new ReplayPool({ workers: 3, turnMs: 200 });
  const bad = coreOf(SPIN), fair = coreOf(FAIR);
  pool.struck.set(bad.hash, { at: pool.now(), clean: 0 });
  let most = 0;
  const watch = setInterval(() => { let k = 0; for (const r of pool.live) if (r.lane === bad.hash) k++; most = Math.max(most, k); }, 5);
  const jobs = [pool.submit(job(bad, 'bad:a', 4242)), pool.submit(job(bad, 'bad:b', 7)), pool.submit(job(bad, 'bad:c', 1)), pool.submit(job(fair, 'fair:x', 1))];
  const answers = await Promise.all(jobs);
  clearInterval(watch);
  console.log(`  #5838 most jobs of the struck core at once: ${most}; answers ${answers.map((a) => a.ok).join(',')}`);
  assert.equal(most, 1);
  assert.deepEqual(answers.map((a) => a.ok), [false, true, true, true]);
});

test('#5838: the strike lapses after 1 h (fake clock) or after 5 jobs in a row that finished; a strike renews it', { timeout: 60000 }, async () => {
  let clock = 1_000_000;
  const pool = new ReplayPool({ now: () => clock });
  const fair = coreOf(FAIR);
  // 1 h without a new strike
  pool.struck.set(fair.hash, { at: clock, clean: 0 });
  clock += STRIKE_LAPSE_MS - 1;
  assert.equal(pool.isStruck(fair.hash), true);
  clock += 1;
  assert.equal(pool.isStruck(fair.hash), false, 'the strike did not lapse after an hour');
  assert.equal(pool.struck.has(fair.hash), false);
  // 5 clean jobs in a row
  pool.struck.set(fair.hash, { at: clock, clean: 0 });
  for (let i = 0; i < STRIKE_CLEAN_JOBS; i++) {
    assert.equal(pool.isStruck(fair.hash), true, `lapsed after ${i} clean jobs`);
    const a = await pool.submit(job(fair, `fair:${i}`, 1));
    assert.equal(a.ok, true, a.why);
  }
  assert.equal(pool.isStruck(fair.hash), false, `the strike did not lapse after ${STRIKE_CLEAN_JOBS} clean jobs`);
  // a strike in between starts the count again (renewal), and its time too
  const bad = coreOf(SPIN);
  pool.struck.set(bad.hash, { at: clock - STRIKE_LAPSE_MS + 10, clean: STRIKE_CLEAN_JOBS - 1 });
  const s = await pool.submit(job(bad, 'bad:spin', 4242));
  assert.match(s.why, new RegExp(`did not stop within ${STRUCK_CALL_MS} ms`));
  assert.deepEqual(pool.struck.get(bad.hash), { at: clock, clean: 0 });
  clock += 20;
  assert.equal(pool.isStruck(bad.hash), true, 'the renewed strike lapsed on its old time');
});
