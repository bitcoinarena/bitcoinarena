// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5377: AN HONEST CATCH-UP ON A SLOW MACHINE MUST NOT END THE WARM GHOST, and the #3883 bound must still hold for a core that
// spins in its catch-up steps. On a slow CI runner the truck's 150-tick catch-up step took >100 ms; #3883 charged every step beyond
// KEPT_FREE_MS against KEPT_SLOW_MS, a later step's deadline was cut to ~227 ms, it missed, and the thread was ended (ghost-live.test.js
// "a truck already far into its run" failed in CI). Here a core whose step costs a calibrated ~1.2 ms a tick plays the slow machine.
import { test } from 'node:test';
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
// the step's second word sets how long step() works: a slow machine for an honest core, or a core spinning on purpose
const SLOW_STEP = (tag) => `export const CORE = { name: 'slow-step-${tag}', RUN_TICKS: 6000, INPUT_WORDS: 5,
  start: () => ({ t: 0, x: 0 }), eventsOf: () => ({ count: {}, before() {} }),
  step(st, w) { st.t++; let x = st.x; for (let i = 0; i < w[1]; i++) x = (x * 31 + i) | 0; st.x = x; },
  picture: (st) => ({ x: st.x & 1, z: 0, heading: 0 }),
  stateHash: (st) => 'h' + st.t, result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }) };`;
const EVENTS = { liquidations: [], loads: [], samples: [], tapes: [] };
const words = (count, k) => Array.from({ length: count }, () => [0, k, 0, 0, 0]);

/** loop count k for which one tick of step() costs about `ms` on this machine */
function calibrate(box, id, ms) {
  let k = 1000, from = 1;
  for (;;) {
    const t0 = performance.now();
    box.call('stepTo', { id, events: EVENTS, from, words: words(10, k) });
    from += 10;
    const per = (performance.now() - t0) / 10;
    if (per > 2 || k >= 1e8) return { k: Math.max(1, Math.round(k * ms / per)), from };
    k *= 2;
  }
}

test('#5377: an honest 6000-tick catch-up at ~1.2 ms a tick (a slow machine) keeps its warm ghost', () => {
  const box = sandbox.sandboxFor(coreOf(SLOW_STEP('honest')));
  const id = box.call('open', { seedWord: 1, config: {}, runTicks: 6000 });
  let { k, from } = calibrate(box, id, 1.2);
  const held = [];
  let failed = null;
  while (from + 150 <= 6000) {
    const t0 = performance.now();
    try { box.call('stepTo', { id, events: EVENTS, from, words: words(150, k) }); }
    catch (e) { failed = e.message; break; }
    held.push(Math.round(performance.now() - t0));
    from += 150;
  }
  const sorted = [...held].sort((a, b) => a - b);
  console.log('  FACTS:', JSON.stringify({ k, steps: held.length, medianMs: sorted[sorted.length >> 1], maxMs: sorted[sorted.length - 1],
    tickFreeMs: sandbox.KEPT_TICK_FREE_MS, failed }));
  assert.equal(failed, null, `an honest catch-up was cut off after ${held.length} steps`);
  assert.ok(held.length >= 39, `${held.length} steps`);
});

test('#5377 vs #3883: a core spinning in 150-tick catch-up steps just inside STEP_MS is still refused within a bounded total', () => {
  const box = sandbox.sandboxFor(coreOf(SLOW_STEP('spin')));
  const id = box.call('open', { seedWord: 1, config: {}, runTicks: 6000 });
  // ~0.65 x STEP_MS a 150-tick step: each ask answers inside its deadline, never a miss
  let { k, from } = calibrate(box, id, 0.65 * sandbox.STEP_MS / 150);
  const held = [];
  let refused = null;
  for (let i = 0; i < 39 && !refused; i++) {
    const t0 = performance.now();
    try { box.call('stepTo', { id, events: EVENTS, from, words: words(150, k) }); from += 150; } catch (e) { refused = e.message; }
    held.push(Math.round(performance.now() - t0));
  }
  const total = held.reduce((a, b) => a + b, 0);
  const free = 150 * sandbox.KEPT_TICK_FREE_MS;
  console.log('  FACTS:', JSON.stringify({ k, asks: held.length, heldMs: held, totalMs: total, freePerAskMs: free, refused }));
  assert.ok(refused, `a core spinning ${held[0]} ms a step was asked ${held.length} times and never refused`);
  assert.ok(total <= 2 * sandbox.KEPT_SLOW_MS + held.length * free + 500, `held the seat's thread ${total} ms`);
});
