// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q93-longrun-hosting-2: A CORE PROCESS THAT NEVER STARTS IS STARTED AGAIN WITHOUT END - THE #3557 STEP-DOWN NEVER FIRES.
//
// core-supervisor.js lost(): a core process that ends before 'ready' in 'auto' is meant to step `mode` down (bwrap -> node -> plain, said
// once in the log) and re-send what waited. But `mode` is still the string 'auto' - runnerCommand resolves 'auto' locally and never writes
// it back - so `mode === k.started` ('bwrap' / 'node') is never true: mode is not stepped down, and the queued spawn is sent straight back
// to toChild, which starts the SAME command again, which dies again... A machine whose bwrap cannot create its namespaces (a container
// without user namespaces, an AppArmor / sysctl change from an OS update during the seat's uptime) - or whose permission flags do not
// start - starts core processes in an endless loop, and no core ever loads: every game's round is refused by this seat (LOAD_MS each).
//
// Safe behaviour: a core process that cannot start is started a bounded number of times (the designed step-down), not without end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';

const SUP = new URL('../src/core-supervisor.js', import.meta.url).href;

// The supervisor thread as core-sandbox.js starts it, with child_process.spawn wrapped: every spawn is recorded, and the FIRST child is
// killed at once - before it can say 'ready' (what an OOM kill or a SIGKILL of a starting process does).
const WRAP = `
const { parentPort } = require('node:worker_threads');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const orig = cp.spawn;
const kids = [];
let n = 0;
cp.spawn = function (cmd, args, opts) {
  const p = orig.call(this, cmd, args, opts);
  kids.push(p);
  n += 1;
  parentPort.postMessage({ spawned: { n, cmd, args } });
  if (n >= 1) p.kill('SIGKILL');
  return p;
};
syncBuiltinESMExports();
parentPort.on('message', (m) => { if (m && m.type === 'cleanup') { for (const p of kids) { try { p.kill('SIGKILL'); } catch {} } parentPort.postMessage({ cleaned: true }); } });
import(${JSON.stringify(SUP)});
`;

const CORE = `export const DECIDE = { name: 'q93', decide() { return 'DRAW'; } };`;

test('q93-2: a core process that dies before ready every time is not started again without end', async () => {
  const spawned = [];
  const w = new Worker(WRAP, { eval: true, env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: 'auto' }, execArgv: [] });
  w.on('message', (m) => { if (m && m.spawned) spawned.push(m.spawned); });
  const { port1: report, port2: reportFar } = new MessageChannel();
  report.on('message', () => {});
  w.postMessage({ type: 'report', port: reportFar }, [reportFar]);
  const { port1, port2 } = new MessageChannel();
  port1.on('message', () => {});
  w.postMessage({ type: 'spawn', id: 1, group: 'group-a', files: [['core.mjs', CORE]], entry: 'core.mjs', name: 'q93-1', port: port2,
    ctrl: new SharedArrayBuffer(8 * 4), arrayBudget: 0, liveCap: 0, answerMax: 1 << 20,
    heap: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }, triggerMb: 400 }, [port2]);
  try { await new Promise((r) => setTimeout(r, 3000)); }
  finally {
    w.postMessage({ type: 'cleanup' });
    await new Promise((r) => setTimeout(r, 300));
    port1.close(); report.close();
    await w.terminate();
  }
  const perm = (s) => s.args.some((a) => /^--(experimental-)?permission$/.test(a));
  console.log(`q93-2 core processes started in 3 s for ONE core spawn: ${spawned.length}; modes: ${[...new Set(spawned.map((s) => `${String(s.cmd).split('/').pop()}${perm(s) ? '+permission' : ' plain'}`))].join(', ')}`);
  // killed at its start: three times under bwrap, then once under node's permission model (kanban #5184)
  assert.ok(spawned.length <= 4, `${spawned.length} core processes were started for one core in 3 s: the step-down never fired and the start loops`);
});
