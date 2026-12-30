// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The planner of ahead.mjs as a process of its own at normal priority (kanban #7581): a choice takes some hundred milliseconds of a processor, and
// neither the page's thread nor the driver's waits for it.
import { setPriority } from 'node:os';
import { pick, plan, stateFrom, truckOf, keysOf, wordsOf, CHOICES } from './ahead.mjs';
import { keysFor, WAY_A } from './steer.mjs';

try { setPriority(0, 0); } catch { /* started at a lower one that may not be raised */ }
const core = process.env.AHEAD_CORE, { CORE } = await import(`${core}/adapter.js`), S = await import(`${core}/state.js`);
const template = CORE.start(1, null, { runTicks: 4920, slot: 0 }), choices = process.env.AHEAD_COAST === '1' ? CHOICES : CHOICES.slice(0, 3);
let side = 0;
process.on('message', ({ id, kind, snap, prev, lag }) => {
  try {
    const st = stateFrom(template, snap); side ||= truckOf(S, st).z < 0 ? -1 : 1;
    const t0 = Date.now();
    const answer = kind === 'plan' ? { plan: plan({ CORE, S, keysFor, way: WAY_A, st, side, choices }).map(keysOf) }
      : { keys: keysOf(pick({ CORE, S, keysFor, way: WAY_A, st, side, prev: wordsOf(prev), lag, choices })) };
    process.send({ id, ms: Date.now() - t0, ...answer });
  } catch (e) { process.send({ id, why: String(e.message || e).slice(0, 200) }); }
});
process.on('disconnect', () => process.exit(0));
process.send({ ready: true });
