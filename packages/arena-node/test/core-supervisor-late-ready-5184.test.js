// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5184: A CORE PROCESS'S 'ready' HANDLED AFTER ITS EXIT (OR SAID TWICE) THREW IN THE SUPERVISOR THREAD.
//
// core-supervisor.js: lost() (the child's 'exit') sets k.queued = null, and so does the first 'ready'. A later 'ready' then iterated null
// ("q is not iterable", seen in CI in wf1489-q93-longrun-hosting-2): the throw is in a ChildProcess listener, uncaught, and it ends the
// supervisor thread with every other core it hosts. Here the order is forced, not left to load: the fake 'ready' is emitted on the child
// after its 'exit' was handled, or after its real 'ready'. The supervisor must not throw, and a second group's core is still served.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';

const SUP = new URL('../src/core-supervisor.js', import.meta.url).href;

// The supervisor thread as core-sandbox.js starts it, with child_process.spawn wrapped: the FIRST child gets the fault of workerData.fault.
// (the wrapper's listeners are added before the supervisor's, so setImmediate puts the fake 'ready' after the supervisor's own handling)
const WRAP = `
const { parentPort, workerData } = require('node:worker_threads');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const orig = cp.spawn;
const kids = [];
cp.spawn = function (cmd, args, opts) {
  const p = orig.call(this, cmd, args, opts);
  kids.push(p);
  const fake = () => setImmediate(() => { parentPort.postMessage({ faulted: true }); p.emit('message', { t: 'ready' }); });
  if (kids.length === 1 && workerData.fault === 'late') { p.once('exit', fake); p.kill('SIGKILL'); }
  if (kids.length === 1 && workerData.fault === 'twice') p.once('message', (m) => { if (m && m.t === 'ready') fake(); });
  return p;
};
syncBuiltinESMExports();
parentPort.on('message', (m) => { if (m && m.type === 'cleanup') { for (const p of kids) { try { p.kill('SIGKILL'); } catch {} } parentPort.postMessage({ cleaned: true }); } });
import(${JSON.stringify(SUP)});
`;

const CORE = `export const DECIDE = { name: 'r5184', decide() { return 'DRAW'; } };`;

const spawnMsg = (id, group, port) => ({ type: 'spawn', id, group, files: [['core.mjs', CORE]], entry: 'core.mjs', name: `r5184-${id}`, port,
  ctrl: new SharedArrayBuffer(8 * 4), arrayBudget: 0, liveCap: 0, answerMax: 1 << 20,
  heap: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }, triggerMb: 400 });

const within = (p, ms, what) => {
  let t;
  return Promise.race([p, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`${what}: not within ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(t));
};

for (const fault of ['late', 'twice']) {
  test(`#5184: a core process's 'ready' ${fault === 'late' ? 'after its exit' : 'said twice'} does not end the supervisor; another group's core is served`, async () => {
    const errors = [];
    let exited = null;
    const w = new Worker(WRAP, { eval: true, env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: 'node', fault }, execArgv: [] });
    w.on('error', (e) => errors.push(String(e && e.message || e)));
    w.on('exit', (code) => { exited = code; });
    const faulted = new Promise((r) => w.on('message', (m) => { if (m && m.faulted) r(); }));
    const { port1: report, port2: reportFar } = new MessageChannel();
    report.on('message', () => {});
    w.postMessage({ type: 'report', port: reportFar }, [reportFar]);
    const a = new MessageChannel(), b = new MessageChannel();
    a.port1.on('message', () => {});
    try {
      w.postMessage(spawnMsg(1, 'group-a', a.port2), [a.port2]);
      await within(faulted, 15000, 'the fault');
      // the supervisor's handling of the fake 'ready' has run (or thrown) by the next turn of its loop
      await new Promise((r) => setTimeout(r, 200));
      const served = new Promise((r) => b.port1.once('message', r));
      w.postMessage(spawnMsg(2, 'group-b', b.port2), [b.port2]);
      const answer = await within(served, 15000, 'group-b\'s load answer').catch((e) => e);
      console.log(`#5184 ${fault}: supervisor errors ${JSON.stringify(errors)}, exit ${exited}, group-b answer ${JSON.stringify(answer instanceof Error ? answer.message : answer).slice(0, 120)}`);
      assert.deepEqual(errors, [], 'nothing was thrown in the supervisor thread');
      assert.equal(exited, null, 'the supervisor thread is still running');
      assert.ok(!(answer instanceof Error), `the second group's core was not served: ${answer && answer.message}`);
    } finally {
      if (exited === null) { w.postMessage({ type: 'cleanup' }); await new Promise((r) => setTimeout(r, 300)); }
      a.port1.close(); b.port1.close(); report.close();
      await w.terminate();
    }
  });
}
