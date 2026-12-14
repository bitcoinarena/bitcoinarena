// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4729 (audit wf20 d1-longrun-hosting-1)
// wf20 d1-longrun-hosting-1 (gap in the #4301 fix): a core PROCESS (core-supervisor.js, #3732) that the machine kills (OOM killer SIGKILL)
// while a core loads in it is not the core's fault - as #4301 ruled for the compile-apart child, and #4215 for a heap death at load. Safe
// behaviour: the refusal is not kept by sandboxFor; the next ask loads the core again. On 801336e17 the death text "the core's thread died in
// loading (the core process ended (SIGKILL))" matches none of sandboxFor's transient patterns, so the game version stays refused on the seat
// until a restart (every replay/decide of its rounds fails there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { sandboxFor } from '../src/core-sandbox.js';

const dir = mkdtempSync(join(tmpdir(), 'wf20-d1-1-'));
const coreOf = (name, src) => { const file = join(dir, `${name}.mjs`); writeFileSync(file, src); return { name, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href }; };
const body = (tag, n) => `// ${tag}\nlet x = 0;\nfor (let i = 0; i < ${n}; i++) x = (x + i) | 0;\nexport const DECIDE = { name: "slow-load-" + (x & 1), decide() { return {}; } };\n`;
const ask = (core) => { const t0 = Date.now(); try { sandboxFor(core); return { ok: true, ms: Date.now() - t0 }; } catch (e) { return { ok: false, why: e.message, ms: Date.now() - t0 }; } };

test('a core process killed by the machine while the core loads is not kept as the core\'s refusal', () => {
  // calibrate: the load's fixed cost and the loop's cost per iteration here (twins: other hashes, their own core processes)
  const n1 = 2e8, n2 = 8e8;
  const t1 = ask(coreOf('twin1', body('twin1', n1))), t2 = ask(coreOf('twin2', body('twin2', n2)));
  assert.equal(t1.ok && t2.ok, true, `twins load: ${t1.why || t2.why}`);
  const slope = Math.max(1e-7, (t2.ms - t1.ms) / (n2 - n1)), over = Math.max(0, t1.ms - slope * n1);
  const n = Math.min(4e10, Math.round(3000 / slope));
  const twin = { ms: Math.round(over + slope * n) };
  const killAt = Math.round(over + 1500);
  // the machine (OOM killer) SIGKILLs the core processes at ~70% of the load
  const killer = spawn('sh', ['-c', `sleep ${(killAt / 1000).toFixed(2)}; exec pkill -KILL -P ${process.pid} -f core-runner`], { stdio: 'ignore' });
  killer.unref();
  const core = coreOf('victim', body('victim', n));
  const a = ask(core);
  const b = ask(core);
  console.log('  FACTS wf20-d1-1:', JSON.stringify({ t1: t1.ms, t2: t2.ms, n, expectMs: twin.ms, killAt, a, b }));
  assert.equal(a.ok, false, 'the kill landed inside the load (else the test proves nothing)');
  assert.match(a.why, /core process ended/);
  // the next ask loads the core again: it may end as any fresh load does (the calibration can misjudge the load's length, so a load
  // that runs past LOAD_MS is accepted), but it is never the kept refusal of the machine's kill
  assert.ok(b.ok || (b.why !== a.why && b.ms >= 100), `the next ask loads the core again; got the kept refusal after ${b.ms} ms: ${b.why}`);
});
