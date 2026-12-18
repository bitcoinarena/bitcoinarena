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
  // the machine (OOM killer) SIGKILLs the core process once its tree has run 0.4 s of CPU, so the kill lands inside the load. Not at a
  // time sized from twin loads: the same loop loads in ~0.4 s or ~3.4 s as V8 optimizes it or not (CI 2026-12-18 and the test host)
  const n = 1.5e9;
  const killer = spawn(process.execPath, ['-e', `
const fs = require('fs');
const procs = () => fs.readdirSync('/proc').filter((d) => /^[0-9]+$/.test(d)).flatMap((p) => {
  try { const f = fs.readFileSync('/proc/' + p + '/stat', 'utf8').split(') ')[1].split(' '); return [{ pid: +p, ppid: +f[1], cpu: +f[11] + +f[12] }]; } catch { return []; } });
const cpuOf = (all, pid) => all.filter((x) => x.pid === pid || x.ppid === pid).reduce((t, x) => t + (x.pid === pid ? x.cpu : cpuOf(all, x.pid)), 0);
const runner = (pid) => { try { return pid !== process.pid && fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('core-runner'); } catch { return false; } };
setInterval(() => { const all = procs();
  for (const c of all.filter((x) => x.ppid === ${process.pid} && runner(x.pid))) if (cpuOf(all, c.pid) >= 40) { process.kill(c.pid, 'SIGKILL'); process.exit(0); } }, 50);
setTimeout(() => process.exit(0), 30000);`], { stdio: 'ignore' });
  killer.unref();
  const core = coreOf('victim', body('victim', n));
  const a = ask(core);
  const b = ask(core);
  console.log('  FACTS wf20-d1-1:', JSON.stringify({ n, a, b }));
  assert.equal(a.ok, false, 'the kill landed inside the load (else the test proves nothing)');
  assert.match(a.why, /core process ended/);
  // the next ask loads the core again: it may end as any fresh load does (in V8's slower mode the load can run past LOAD_MS, which is
  // accepted), but it is never the kept refusal of the machine's kill
  assert.ok(b.ok || (b.why !== a.why && b.ms >= 100), `the next ask loads the core again; got the kept refusal after ${b.ms} ms: ${b.why}`);
});
