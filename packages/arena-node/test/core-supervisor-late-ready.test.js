// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A CORE PROCESS KILLED AS IT STARTS (kanban #5184). Two things follow from it in the supervisor thread:
//  - A bwrap killed then can leave the runner inside alive: the exit seen is bwrap's, and the runner's 'ready' comes after it. The supervisor had by
//    then handed on what waited for that process (k.queued = null), and going through the list again threw "q is not iterable": uncaught, it ended
//    the supervisor thread. The late 'ready' is passed over, and the runner that lives on is ended.
//  - A kill says nothing about the machine: the core process is started again under bwrap. The third kill in a row of one core, or a bwrap that ends by itself,
//    is a machine that cannot run it, and steps down as before (kanban #4871).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, MessageChannel } from 'node:worker_threads';

const SUP = new URL('../src/core-supervisor.js', import.meta.url).href;

// The supervisor thread as core-sandbox.js starts it, with child_process.spawn wrapped: the n-th start gets the n-th fault of workerData.faults.
// The runner bwrap would start is started without it, so that the test asks nothing of the machine's own bwrap; which one was asked for is said.
//   'late': the exit is said at the first message, the message after it, and the child lives on, as the runner of a killed bwrap does
//   'twice': its 'ready' is said a second time; 'kill': killed at once; a number: ends by itself with that exit code
const WRAP = `
const { parentPort, workerData } = require('node:worker_threads');
const cp = require('node:child_process');
const fs = require('node:fs');
// only Linux has a bwrap: on any other system the supervisor would never ask for one (kanban #7723)
Object.defineProperty(process, 'platform', { value: 'linux' });
const { syncBuiltinESMExports } = require('node:module');
const orig = cp.spawn, exists = fs.existsSync;
fs.existsSync = (f) => f === '/usr/bin/bwrap' || exists(f);
const kids = [];
cp.spawn = function (cmd, args, opts) {
  const fault = workerData.faults[kids.length], bwrap = cmd === '/usr/bin/bwrap', node = fs.realpathSync(process.execPath);
  if (bwrap) args = args.slice(args.lastIndexOf(node) + 1);
  if (typeof fault === 'number') args = ['-e', 'process.exit(' + fault + ')'];
  const p = orig.call(this, node, args, opts);
  kids.push(p);
  parentPort.postMessage({ started: bwrap ? 'bwrap' : 'node' });
  if (fault === 'kill') p.kill('SIGKILL');
  if (fault === 'twice') p.once('message', (m) => setImmediate(() => { p.emit('message', m); parentPort.postMessage({ again: m }); }));
  if (fault === 'late') {
    const emit = p.emit; let said = false;
    p.emit = function (ev, ...x) {
      if (ev === 'message' && !said) { said = true; emit.call(p, 'exit', null, 'SIGKILL'); parentPort.postMessage({ late: x[0] }); }
      if (ev === 'exit') { parentPort.postMessage({ ended: true }); return true; }
      return emit.call(p, ev, ...x);
    };
  }
  return p;
};
syncBuiltinESMExports();
parentPort.on('message', (m) => { if (m && m.type === 'end') { const p = kids.at(-1); p.once('exit', () => setImmediate(() => parentPort.postMessage({ dead: true }))); p.kill('SIGKILL'); } });
parentPort.on('message', (m) => { if (m && m.type === 'cleanup') { for (const p of kids) { try { p.kill('SIGKILL'); } catch {} } parentPort.postMessage({ cleaned: true }); } });
// a message sent before the supervisor listens is lost: these listeners have opened the port (kanban #7723)
import(${JSON.stringify(SUP)}).then(() => parentPort.postMessage({ up: true }));
`;

const CORE = `export const DECIDE = { name: 'late', decide() { return 'DRAW'; } };`;

/** A supervisor whose starts get `faults`: `core(group)` loads a core, by default of a new group, `end()` kills the newest process, `said(key)` waits for the wrapper's word. */
async function supervised(faults, run) {
  const w = new Worker(WRAP, { eval: true, env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: 'auto', faults }, execArgv: [] });
  const starts = [], heard = [], open = []; let failed = null, wake = () => {};
  w.on('error', (e) => { failed = e; wake(); });
  w.on('message', (m) => { if (m.started) starts.push(m.started); else heard.push(m); wake(); });
  const until = async (what, get) => {
    const end = Date.now() + 60000;   // only the end of a wait for what never comes: a slow machine starts a node process in many seconds
    for (;;) {
      if (failed) assert.fail(`the supervisor thread ended: ${failed.message}`);
      const v = get(); if (v !== undefined) return v;
      if (Date.now() > end) assert.fail(`${what}: not within 60 s, starts: ${starts.join(' ')}`);
      await new Promise((r) => { const t = setTimeout(r, 200); wake = () => { clearTimeout(t); r(); }; });
    }
  };
  let id = 0;
  const core = async (group) => {
    const { port1, port2 } = new MessageChannel(), ctrl = new SharedArrayBuffer(8 * 4); open.push(port1); id++;
    let answer; port1.on('message', (m) => { answer = m; wake(); });
    w.postMessage({ type: 'spawn', id, group: group || `group-${id}`, files: [['core.mjs', CORE]], entry: 'core.mjs', name: `late-${id}`, port: port2,
      ctrl, arrayBudget: 0, liveCap: 0, answerMax: 1 << 20, heap: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }, triggerMb: 400 }, [port2]);
    await until('the load of a core', () => answer);
  };
  const said = (key) => until(`the word '${key}'`, () => heard.find((m) => key in m)?.[key]);
  const end = () => { w.postMessage({ type: 'end' }); return said('dead'); };
  try { await said('up'); await run({ core, said, end, starts }); } finally {
    if (!failed) { w.postMessage({ type: 'cleanup' }); await said('cleaned').catch(() => {}); }
    for (const p of open) p.close();
    await w.terminate();
  }
}

test("a 'ready' after the exit does not end the supervisor, and the process that lived on is ended", () => supervised(['late'], async ({ core, said, starts }) => {
  await core();
  assert.equal((await said('late')).t, 'ready', 'the case itself: the message said after the exit is the ready one');
  await core();
  await said('ended');
  assert.deepEqual(starts, ['bwrap', 'bwrap', 'bwrap']);
}));

test("a 'ready' said twice does not end the supervisor", () => supervised(['twice'], async ({ core, said }) => {
  await core();
  assert.equal((await said('again')).t, 'ready');
  await core();
}));

// [what the starts meet, how many cores are loaded one after another, what they are started under]
for (const [name, faults, cores, starts] of [
  ['one kill: bwrap again', ['kill'], 1, 'bwrap bwrap'],
  ['a kill of the process inside, which bwrap answers with 128 + the signal: bwrap again', [137], 1, 'bwrap bwrap'],
  ['three kills in a row: node', ['kill', 'kill', 'kill'], 2, 'bwrap bwrap bwrap node node'],
  ['a bwrap that ends by itself: node at once', [1], 2, 'bwrap node node'],
]) test(`killed at its start - ${name}`, () => supervised(faults, async (s) => {
  for (let i = 0; i < cores; i++) await s.core();
  assert.equal(s.starts.join(' '), starts);
}));

test("killed at its start - a 'ready' between them ends the row", () => supervised(['kill', 'kill', null, 'kill', 'kill'], async ({ core, end, starts }) => {
  await core('same'); await end(); await core('same');
  assert.deepEqual(starts, Array(6).fill('bwrap'));
}));

test('killed at its start - several cores at once: each is started again under bwrap', () => supervised(['kill', 'kill', 'kill', 'kill'], async ({ core, starts }) => {
  await Promise.all([core(), core(), core(), core()]);
  assert.deepEqual(starts, Array(8).fill('bwrap'));
}));
