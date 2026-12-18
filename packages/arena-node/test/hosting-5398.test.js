// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5398 (audit #1489 r41-hosting-2) (gap in #4140 / #4231 / #4797): decide, runTicks, runTicksFits and levelSeed answers are each held to a
// few kB before core-sandbox.js revives them on the seat's own thread - but the META answer, asked at EVERY load of a core (loadCore:
// `revive(kept.call('meta', ...))`, sandboxChecked at registration and start, sandboxFor after each idle sweep, loadKept, the day board's
// h2hSandboxFor ...) is revived up to ANSWER_MAX (4 MB). core-driver.js readMeta() hands back CORE.name / DECIDE.name as the core wrote it,
// so a game core whose `name` is a 1.5 M-value array makes every load run ~1.5 M reviver calls in the seat's thread.
// SAFE BEHAVIOUR: a meta answer is bounded like the other small asks (a name, a few flags and integers): a padded one is refused before it is
// parsed on the seat's thread, and the core's name the node reads is a short string (or null when the core names none as a string).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, sandboxChecked } from '../src/core-sandbox.js';
import { trialRun } from '../src/plugin-trial.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const N = 1500000;
const SRC = `export const CORE = { name: Array(${N}).fill(0), RUN_TICKS: 10, runTicksFits(t) { return t <= 10; },
  start() { return { t: 0 }; }, step(s) { s.t++; }, result() { return { outcome: 'DONE', score: 0 }; }, stateHash() { return '00'; }, eventsOf() { return { before() {}, count: {} }; } };`;

test('#5398: a core\'s padded meta answer is not revived on the seat thread at every load', () => {
  // the plugin trial (a replayed game's run-length trial) passes it: nothing it asks is padded
  const tried = trialRun(SRC, { resultType: RESULT_TYPE.REPLAY ?? 0, runTicksMax: 10 }, { configs: [] });
  console.log(`plugin trial: ok=${tried.ok} ${tried.why || ''}`);
  // a seat's load of the installed core (sandboxChecked: registration, each start, loadKept, sandboxFor after the idle sweep)
  const dir = mkdtempSync(join(tmpdir(), 'hosting-5398-'));
  writeFileSync(join(dir, 'core.mjs'), SRC);
  const hash = createHash('sha256').update(SRC).digest('hex');
  const t0 = performance.now();
  let meta = null, why = null;
  try { meta = sandboxChecked({ name: 'padded', hash, url: pathToFileURL(join(dir, 'core.mjs')).href }).meta; } catch (e) { why = e.message; }
  const ms = performance.now() - t0;
  // the revive alone, as the seat's thread runs it (core-sandbox.js revive: JSON.parse with a reviver)
  const json = JSON.stringify({ core: true, name: Array(N).fill(0) });
  const r0 = performance.now(); JSON.parse(json, (k, x) => x); const reviveMs = performance.now() - r0;
  console.log(`seat load: ${why ? `refused (${why.slice(0, 120)})` : `loaded, meta.name is ${Array.isArray(meta.name) ? `an array of ${meta.name.length}` : typeof meta.name}`} in ${ms.toFixed(0)} ms; meta answer ${json.length} chars, its revive alone ${reviveMs.toFixed(0)} ms of the seat's thread`);
  const boxed = (() => { try { const b = loadCore({ files: new Map([['core.mjs', SRC]]), entry: 'core.mjs' }); const m = b.meta; b.end(); return m; } catch { return null; } })();
  assert.ok(why !== null || meta.name === null || (typeof meta.name === 'string' && meta.name.length <= 256),
    `a core's ${json.length}-character meta answer (name: ${N} values) was revived on the seat's thread at load`);
  assert.ok(boxed === null || boxed.name === null || typeof boxed.name === 'string', 'loadCore hands the node a core-built object as the core\'s name');
});
