// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92-game-play-1 (malicious game author): a replay core whose runTicks(config) answers a padded ~4 MB array instead of an
// integer. The plugin trial (trialRunLength) never checks that runTicks answers an integer, so it passes. At the seat, POST /round
// calls runLengthFitsAsync (server.js) -> runLengthFits -> runTicksOf -> s.call('runTicks') on the seat's own thread: the answer is
// kept in the PURE memo as its JSON text and REVIVED AGAIN (JSON.parse with a per-value reviver) on every ask - every POST /round
// naming that game, by anyone, holds the seat's thread for the whole re-parse, with no deadline or count.
// SAFE BEHAVIOUR: either the trial refuses a runTicks that is not an integer, or one POST /round's run-length check costs the
// seat's thread no more than a moment (here: 150 ms) once the core's answer is known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { trialRun } from '../src/plugin-trial.js';
import { runLengthFitsAsync, runLengthFits } from '../src/plugins.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';

const SRC = `const PAD = 2090000;
export const CORE = Object.freeze({ name: 'pad', RUN_TICKS: 300, INPUT_WORDS: 5,
  runTicks(config) { const a = new Array(PAD); for (let i = 0; i < PAD; i++) a[i] = 0; return a; },
  start: () => ({}), eventsOf: () => ({ count: {}, before() {} }), step() {}, stateHash: () => 'h',
  result: () => ({ outcome: 'DELIVERED', score: 0, heat: 0 }) });
`;

test('q92-1: a runTicks answer that is no integer is refused, or re-asking it costs the seat thread no more than a moment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q92-1-'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'core.mjs'); writeFileSync(file, SRC);
  const core = { name: 'pad', hash: createHash('sha256').update(SRC).digest('hex'), url: pathToFileURL(file).href };
  // the trial as registrationFromPackage runs it (a generous deadline: the test machine is loaded; the seat's TRIAL_MS is 1.5 s)
  const trial = trialRun(SRC, { resultType: RESULT_TYPE.REPLAY, runTicksMax: 300 }, { ms: 20000, configs: ['00'.repeat(32)] });
  console.log(`trial: ${JSON.stringify(trial).slice(0, 200)}`);
  if (!trial.ok) return;   // refused at the trial: safe
  // POST /round: the non-blocking warm-up, then the synchronous check it ends with (and round.open asks the same again)
  const held = [];
  for (let i = 0; i < 3; i++) {
    await runLengthFitsAsync(core, {}, 300);
    const t0 = performance.now();
    const r = runLengthFits(core, {}, 300);
    held.push(Math.round(performance.now() - t0));
    if (i === 0) console.log(`runLengthFits: ok=${r.ok} why length ${r.why ? r.why.length : 0}`);
  }
  console.log(`seat-thread hold per POST /round run-length check (sync part only, round.open repeats it): ${held.join(', ')} ms`);
  assert.ok(Math.max(...held) < 150,
    `the trial passed a core whose runTicks answers a ${'~4 MB'} array, and each POST /round's run-length check then held the seat's own thread ${held.join(', ')} ms re-reading the memoized answer`);
});
