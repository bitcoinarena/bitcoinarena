// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-longrun-hosting-1: A RUN LENGTH ASK THAT FAILED ONCE FOR A PASSING REASON IS REFUSED FOR THE LIFE OF THE SEAT.
// plugins.js runLengthFitsAsync / runLengthFits (POST /round, round.open) remember every failed runTicksFits ask in FITS_FAILED,
// keyed by the hosted core object - a WeakMap entry that lives as long as the seat hosts the game. Nothing tells a passing failure
// (the machine paused or swapped, the core process stopped or killed, a load deadline missed on a busy seat) from the core's own
// answer, so one such moment makes every later round of that game at that run length refused on this seat until a restart - although
// sandboxFor deliberately does not keep a timed-out load (#1586, #2710, #3843) for exactly this reason.
// Here the core's process is paused (SIGSTOP, as a suspended VM / laptop sleep / swap storm does) while POST /round's ask runs, then
// resumed. Safe behaviour: once the core answers again, the same run length fits again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as sandbox from '../src/core-sandbox.js';
import * as plugins from '../src/plugins.js';

const DIR = mkdtempSync(join(tmpdir(), 'wf1489-q91-1-'));
const SRC = `export const CORE = { name: 'honest-fits', RUN_TICKS: 600, INPUT_WORDS: 5,
  runTicksFits(t) { return t >= 1 && t <= 600; },
  start: () => ({ t: 0 }), eventsOf: () => ({ count: {}, before() {} }), step(st) { st.t++; }, stateHash: (st) => 'h' + st.t,
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }) };`;
const file = join(DIR, 'core-1.mjs');
writeFileSync(file, SRC);
const core = { name: 'honest fits', hash: createHash('sha256').update(SRC).digest('hex'), url: pathToFileURL(file).href };

// the core process and every process under it: where bwrap runs it (kanban #3557) this process's child is bwrap, and the node that runs the
// core is two levels below - a SIGSTOP to bwrap alone pauses nothing
const coreProcesses = () => {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
  const out = rows.filter((r) => r.ppid === process.pid && /core-runner\.js/.test(r.command)).map((r) => r.pid);
  for (let i = 0; i < out.length; i++) for (const r of rows) if (r.ppid === out[i] && !out.includes(r.pid)) out.push(r.pid);
  return out;
};

test('q91-1: a run length refused while the core process was paused fits again once it answers again', { timeout: 60000 }, async () => {
  const box = sandbox.sandboxFor(core);          // loaded: its core process runs
  assert.equal(box.meta.runTicksFits, true);
  const pids = coreProcesses();
  assert.ok(pids.length >= 1, 'the core process is found');
  // THE PAUSE: the machine stops the core's process for a while (suspend, swap) - POST /round asks for a run length meanwhile
  for (const p of pids) process.kill(p, 'SIGSTOP');
  const resume = new Promise((ok) => setTimeout(() => { for (const p of pids) { try { process.kill(p, 'SIGCONT'); } catch { /* gone */ } } ok(); }, 11500));
  const during = await plugins.runLengthFitsAsync(core, {}, 300);
  await resume;
  console.log(`q91-1 during the pause: ${JSON.stringify(during)}`);
  assert.equal(during.ok, false, 'during the pause the ask fails (expected)');
  // AFTER: the core answers again, healthy
  const direct = await sandbox.sandboxFor(core).callAsync('runTicksFits', { ticks: 300 });
  console.log(`q91-1 the core itself after the pause, runTicksFits(300): ${direct}`);
  assert.equal(direct, true);
  // kanban #4203: a failure of the load is kept PASSING_KEPT_MS (round.open asks right after POST /round, #3556), not for the seat's life
  const realNow = Date.now;
  Date.now = () => realNow() + plugins.PASSING_KEPT_MS + 1;
  let after, afterSync;
  try { after = await plugins.runLengthFitsAsync(core, {}, 300); afterSync = plugins.runLengthFits(core, {}, 300); } finally { Date.now = realNow; }
  console.log(`q91-1 POST /round's check after the pause: ${JSON.stringify(after)} / round.open: ${JSON.stringify(afterSync)}`);
  assert.equal(after.ok, true, 'a passing failure is not kept: the run length fits again once the core answers');
  assert.equal(afterSync.ok, true);
});
