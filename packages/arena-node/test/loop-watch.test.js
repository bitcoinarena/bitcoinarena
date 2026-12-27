// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STALL NAMES WHAT HELD THE LOOP, OR SAYS NOTHING NAMED DID (2026-09-17 19:15, the ghost lag).
//
// Measured from outside the Daily, 32 of the 34 stalls over 300 ms left had no phase name: a pinger can only say WHEN
// a node stopped answering. A stall cannot be read off a stack of what is open either - a timer cannot fire while the
// loop is held, so by the time the watcher runs the phase has returned. So every timed phase writes down the window it
// held and a stall is named by the windows inside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { timed, watchLoop, heldRecently } from '../src/slow.js';

// THE MACHINE IS PLAYED HERE (kanban #7716): on a busy runner a real spin gets less than half of its own time, and the watcher rightly says so.
// `now` is the wall clock, `cpu` what this thread used of the processor, read as Linux gives it (a comm with a space and a bracket, ticks of 10 ms).
function machine(t) {
  const m = { now: 1000, cpu: 500 };
  const readFileSync = fs.readFileSync;
  t.mock.method(performance, 'now', () => m.now);
  t.mock.method(fs, 'readFileSync', (file, ...rest) => (file === `/proc/self/task/${process.pid}/stat`
    ? `${process.pid} (a node) x) R ${'0 '.repeat(10)}${m.cpu / 10} 0 0 0` : readFileSync(file, ...rest)));
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  m.spin = (ms) => { m.now += ms; m.cpu += ms; };
  m.stopped = (ms) => { m.now += ms; };                 // the loop is held and this process burns nothing
  m.turn = (every) => { m.now += every; t.mock.timers.tick(every); };
  return m;
}

test('a stall is named by the timed phase that ran inside it', (t) => {
  const m = machine(t), said = [];
  const watch = watchLoop({ every: 20, over: 80, say: (l) => said.push(l) });
  try {
    timed('a long sum', () => m.spin(200), { over: 1e9 });     // its own logging off: the watcher is what is measured
    m.turn(20);
    assert.equal(said.length, 1, `the watcher said ${said.length} things: ${said.join(' | ')}`);
    assert.match(said[0], /the loop was held 200 ms and in it ran 1 phase\(s\) totalling 200 ms, longest a long sum 200 ms/);
    // AND WHETHER THIS PROCESS WAS RUNNING: a spin uses the processor, so the line says so and does not blame the host.
    assert.match(said[0], /this thread used 200 ms of processor in it/);
    assert.equal(/waiting for the machine/.test(said[0]), false, 'a spin was blamed on the machine');

    // AND A STALL IN SOMETHING NOBODY TIMED SAYS SO, in those words: that is the fact that says what to time next.
    said.length = 0;
    m.spin(200);
    m.turn(20);
    assert.equal(said.length, 1, said.join(' | '));
    assert.match(said[0], /by something nobody timed/);

    // A LOOP HELD WITHOUT THIS PROCESS RUNNING SAYS THE MACHINE, not a phase: a sleeping timer thread is the same
    // shape as a descheduled process, which is what a host carrying a bitcoind at five cores does to a signer node.
    said.length = 0;
    m.stopped(250);
    m.turn(20);
    assert.equal(said.length, 1, said.join(' | '));
    assert.match(said[0], /waiting for the machine, not for itself/);

    // A QUIET LOOP SAYS NOTHING.
    said.length = 0;
    for (let i = 0; i < 10; i++) m.turn(20);
    assert.deepEqual(said, []);
  } finally { watch.stop(); }
});

test('a phase too short to hold anything is not written down, and the ring is bounded', (t) => {
  const m = machine(t);
  const before = heldRecently().length;
  for (let i = 0; i < 50; i++) timed('a quick one', () => m.spin(4), { over: 1e9 });
  assert.equal(heldRecently().length, before, 'a phase under 5 ms was written down');
  for (let i = 0; i < 2100; i++) timed('a slow one', () => m.spin(6), { over: 1e9 });
  assert.equal(heldRecently().length, 2048);
  assert.equal(heldRecently().at(-1).label, 'a slow one');
});

test('the processor time in the line is what this thread really used', async () => {
  const said = [];
  const watch = watchLoop({ every: 20, over: 80, say: (l) => said.push(l) });
  try {
    const from = process.cpuUsage();
    const burnt = () => { const c = process.cpuUsage(from); return (c.user + c.system) / 1000; };
    while (burnt() < 200);                             // by the processor, not by the wall: a busy machine only makes it longer
    for (const stop = Date.now() + 30000; !said.length && Date.now() < stop;) await new Promise((go) => setTimeout(go, 5));
    assert.ok(said.length, 'the watcher said nothing of a loop held for 200 ms');
    const used = Number(said[0].match(/this thread used (\d+) ms of processor in it/)[1]);
    assert.ok(used >= 100, `200 ms were burnt and the line says: ${said[0]}`);
  } finally { watch.stop(); }
});

test('#6104 the work after a phase\'s first await is named by the phase it ends, and a short phase does not name a long hold', async (t) => {
  // on the played machine like the cases above; its clock starts past the windows they left in the ring. The waits are real: only the watcher's interval is played
  const m = machine(t); m.now = 1e6;
  const said = [], watch = watchLoop({ every: 20, over: 80, say: (l) => said.push(l) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await timed('door GET /figures', async () => { await wait(5); m.spin(700); }, { over: 1e9 }); m.turn(20);
    assert.equal(said.length, 1, said.join(' | ')); assert.match(said[0], /by something nobody timed, at its end ended door GET \/figures; this thread used/);
    // the live seats' case: 16 ms of a timed phase in a hold of seconds
    said.length = 0; await timed('door GET /figures', async () => { await wait(5); timed('a small window', () => m.spin(16), { over: 1e9 }); m.spin(700); }, { over: 1e9 }); m.turn(20);
    assert.match(said[0], /in it ran 1 phase\(s\) totalling \d+ ms, longest a small window \d+ ms, [67]\d\d ms of it by something nobody timed, at its end ended door GET \/figures;/);
    // a phase that failed ends too; one that ended before the hold is not named; a hold its phases account for says nothing more
    said.length = 0; await timed('a step that fails', async () => { await wait(5); m.spin(600); throw new Error('no'); }, { over: 1e9 }).catch(() => {}); m.turn(20); assert.match(said[0], /at its end ended a step that fails;/);
    said.length = 0; await timed('over before', async () => { await wait(5); }, { over: 1e9 }); m.turn(20); m.spin(600); m.turn(20); assert.match(said[0], /by something nobody timed; this thread/);
    said.length = 0; timed('a long sum', () => m.spin(700), { over: 1e9 }); m.turn(20); assert.match(said[0], /longest a long sum \d+ ms; this thread/);
  } finally { watch.stop(); }
});
