// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q93-longrun-hosting-3: ONE COMPILE-APART CHILD KILLED FROM OUTSIDE LEAVES A GAME VERSION REFUSED ON THE SEAT UNTIL A RESTART.
//
// core-compile-apart.js judges ANY child that ends by a signal or a non-zero exit as "the core runs out of heap while it compiles",
// keeps that verdict (verdicts), and core-sandbox.js sandboxFor keeps the refusal for the thread's life (cache, never swept: a refused
// entry is never put in askedAt). #3843 exempted a TIMEOUT of that child (the machine's load), but a child killed by the machine - the
// Linux OOM killer or macOS jetsam on a seat short of memory after days of uptime, a V8 "failed to reserve virtual memory" abort of a
// fresh process, a SIGKILL from outside - is the machine's too, and is kept as the core's fault: every later round of that game version
// is refused on this seat ("runs out of heap while it compiles") until the operator restarts it, while the other seats sign.
//
// Safe behaviour: once the passing condition is gone, the next ask loads the same core (as after a timeout, #3843).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { sandboxFor } from '../src/core-sandbox.js';

const DIR = mkdtempSync(join(tmpdir(), 'wf1489-q93-3-'));
const src = `export const DECIDE = { name: 'q93-3', decide() { return 'DRAW'; } };
export const CORE = Object.freeze({ name: 'q93-3', RUN_TICKS: 10, INPUT_WORDS: 5, start: (seed) => ({ seed, t: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }), step(st) { st.t++; },
  stateHash: (st) => 'h' + st.t, result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }) });`;
const file = join(DIR, 'core-q93-3.js');
writeFileSync(file, src);
const core = { name: 'q93-3', hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href };

test('q93-3: a compile-apart child killed once by the machine does not refuse the core for the seat\'s life', () => {
  // the passing event: the one compile child of this core is SIGKILLed (OOM killer / jetsam) - nothing about the core
  const orig = cp.spawnSync;
  let killed = 0;
  cp.spawnSync = function (cmd, args, opts) {
    if (!killed && Array.isArray(args) && args.some((a) => String(a).endsWith('core-compile-child.js'))) {
      killed += 1;
      return { pid: 0, output: [null, '', ''], stdout: '', stderr: '', status: null, signal: 'SIGKILL', error: undefined };
    }
    return orig.call(this, cmd, args, opts);
  };
  syncBuiltinESMExports();
  let first;
  try { first = sandboxFor(core).meta ? 'loaded' : 'loaded'; } catch (e) { first = e.message; }
  cp.spawnSync = orig;
  syncBuiltinESMExports();
  console.log(`q93-3 with the compile child killed once (${killed}): ${first}`);
  // the machine is fine again: the same core, asked again (the next round of that game)
  const later = [];
  for (let i = 0; i < 3; i++) { try { sandboxFor(core); later.push('loaded'); } catch (e) { later.push(e.message); } }
  console.log(`q93-3 asked again after the kill: ${later.join(' | ')}`);
  assert.equal(killed, 1, 'the compile child was not reached');
  assert.equal(later[later.length - 1], 'loaded', `the core is still refused after one killed compile child: ${later[later.length - 1]}`);
});
