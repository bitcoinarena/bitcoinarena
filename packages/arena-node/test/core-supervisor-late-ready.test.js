// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A CORE PROCESS THAT SAYS 'ready' AFTER ITS EXIT. A bwrap killed as it starts can leave the runner inside alive: the exit
// seen is bwrap's, and the runner's 'ready' comes after it. The supervisor had by then handed on what waited for that process
// (k.queued = null), and going through the list again threw "q is not iterable": uncaught, it ended the supervisor thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';

const SUP = new URL('../src/core-supervisor.js', import.meta.url).href;

// The supervisor thread as core-sandbox.js starts it, with child_process.spawn wrapped: the FIRST child's exit is said at its
// first message, and the message given to the supervisor after it. The child itself lives on, as the runner of a killed bwrap does.
const WRAP = `
const { parentPort } = require('node:worker_threads');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const orig = cp.spawn;
let n = 0;
cp.spawn = function (...a) {
  const p = orig.apply(this, a);
  if (++n > 1) return p;
  const emit = p.emit; let said = false;
  p.emit = function (ev, ...x) {
    if (ev === 'message' && !said) { said = true; emit.call(p, 'exit', null, 'SIGKILL'); parentPort.postMessage({ late: x[0], pid: p.pid }); }
    if (ev === 'exit') { parentPort.postMessage({ ended: true }); return true; }
    return emit.call(p, ev, ...x);
  };
  return p;
};
syncBuiltinESMExports();
import(${JSON.stringify(SUP)});
`;

const CORE = `export const DECIDE = { name: 'late', decide() { return 'DRAW'; } };`;

test("a core process whose 'ready' arrives after its exit does not end the supervisor, and does not stay", async () => {
  const w = new Worker(WRAP, { eval: true, env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: 'node' }, execArgv: [] });
  let failed = null, first, last, pid = 0; const exited = new Promise((r) => { first = r; }), ended = new Promise((r) => { last = r; });
  w.on('error', (e) => { failed = e; first(null); });
  w.on('message', (m) => { if (m && 'late' in m) { pid = m.pid; first(m.late); } else if (m && m.ended) last(true); });
  const { port1: report, port2: far } = new MessageChannel();
  w.postMessage({ type: 'report', port: far }, [far]);
  const open = [report];
  const spawn = (id) => {
    const { port1, port2 } = new MessageChannel(); open.push(port1);
    const ctrl = new SharedArrayBuffer(8 * 4);
    w.postMessage({ type: 'spawn', id, group: `group-${id}`, files: [['core.mjs', CORE]], entry: 'core.mjs', name: `late-${id}`, port: port2,
      ctrl, arrayBudget: 0, liveCap: 0, answerMax: 1 << 20, heap: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }, triggerMb: 400 }, [port2]);
    return new Promise((r) => { port1.on('message', r); });
  };
  try {
    spawn(1);
    assert.equal((await exited)?.t, 'ready', 'the case itself: the message held back until after the exit is the ready one');
    const loaded = await Promise.race([spawn(2), new Promise((r) => { setTimeout(r, 20_000, null).unref(); }), new Promise((r) => { w.on('error', () => r(null)); })]);
    assert.equal(failed, null, `the supervisor thread ended: ${failed && failed.message}`);
    assert.ok(loaded, 'the next core, in a process of its own, answered its load');
    assert.ok(await Promise.race([ended, new Promise((r) => { setTimeout(r, 5000, false).unref(); })]), 'the process that outlived its exit is still there');
  } finally {
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ } }
    const done = new Int32Array(new SharedArrayBuffer(4));
    if (!failed) { w.postMessage({ type: 'close', done: done.buffer }); await Promise.race([Atomics.waitAsync(done, 0, 0, 5000).value]); }
    for (const p of open) p.close();
    await w.terminate();
  }
});
