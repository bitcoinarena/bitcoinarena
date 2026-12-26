// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5377: AN HONEST CATCH-UP ON A SLOW MACHINE MUST NOT END THE WARM GHOST, and the #3883 bound must still hold for a core that
// spins in its catch-up steps. On a slow CI runner the truck's 150-tick catch-up step took >100 ms; #3883 charged every step beyond
// KEPT_FREE_MS against KEPT_SLOW_MS, a later step's deadline was cut to ~227 ms, it missed, and the thread was ended (ghost-live.test.js
// "a truck already far into its run" failed in CI). The sandbox reads performance.now() before and after each ask, and here the test says what
// it reads: each step costs exactly what the case names, on any machine. (A core that really worked that long was measured once and then
// judged by the runner's speed of that moment: red in 5 of 5 CI runs on 2026-12-26, green alone. Kanban #7692.) That the two reads
// stand around the ask is not checked here: wf1489-r20-hosting-3-3883.test.js holds the thread for real.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as sandbox from '../src/core-sandbox.js';

const DIR = mkdtempSync(join(tmpdir(), 'ghost-catchup-5377-'));
let n = 0;
function coreOf(src) {
  const file = join(DIR, `core${n++}.mjs`);
  writeFileSync(file, src);
  return { name: 'slow step', hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href };
}
const STEP = (tag) => `export const CORE = { name: 'slow-step-${tag}', RUN_TICKS: 6000, INPUT_WORDS: 5,
  start: () => ({ t: 0 }), eventsOf: () => ({ count: {}, before() {} }),
  step(st) { st.t++; },
  picture: () => ({ x: 0, z: 0, heading: 0 }),
  stateHash: (st) => 'h' + st.t, result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }) };`;
const EVENTS = { liquidations: [], loads: [], samples: [], tapes: [] };
const WORDS = Array.from({ length: 150 }, () => [0, 0, 0, 0, 0]);

/** 150-tick steps over a run of 6000 ticks, each holding the thread msPerStep by the sandbox's clock, until one is refused. */
function catchUp(tag, msPerStep) {
  const box = sandbox.sandboxFor(coreOf(STEP(tag)));
  let at = Math.ceil(performance.now()), asking = false, cost = 0;
  const clock = mock.method(performance, 'now', () => { if (asking) at += cost; asking = !asking; return at; });
  let steps = 0, refused = null;
  try {
    const id = box.call('open', { seedWord: 1, config: {}, runTicks: 6000 });   // costs nothing by this clock, however long the thread takes to load
    cost = msPerStep;
    for (let from = 1; from + 149 <= 6000 && !refused; from += 150) {
      asking = false;
      try { box.call('stepTo', { id, events: EVENTS, from, words: WORDS }); steps++; } catch (e) { refused = e.message; }
    }
  } finally { clock.mock.restore(); }
  console.log('  FACTS:', JSON.stringify({ tag, msPerStep, steps, refused }));
  return { steps, refused };
}

test('#5377: an honest 6000-tick catch-up at 1.2 ms a tick (a slow machine) keeps its warm ghost', () => {
  assert.deepEqual(catchUp('honest', 150 * 1.2), { steps: 40, refused: null });
});

test('#5377 vs #3883: a core spinning in 150-tick catch-up steps just inside STEP_MS is still refused within a bounded total', () => {
  const ms = 0.65 * sandbox.STEP_MS, free = 150 * sandbox.KEPT_TICK_FREE_MS;
  const { steps, refused } = catchUp('spin', ms);
  assert.match(String(refused), /held this seat's thread \d+ ms past/, `a core spinning ${ms} ms a step was never refused in ${steps} steps`);
  assert.equal(steps, Math.ceil(sandbox.KEPT_SLOW_MS / (ms - free)));
});
