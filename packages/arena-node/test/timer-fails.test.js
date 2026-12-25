// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED STORE READ ENDS NO TIMER OF A SEAT (kanban #6881). Measured before (#6124): one read of a locked store that threw inside a timer's pass
// ended the seat's process. At each place the read fails once, and for ever: the seat lives, says it once, and does the work once it can.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { seatOutlives, failsOnceAndForEver } from './timer-fails-run.js';
import { timerPasses } from '../src/timer-pass.js';
import { LockSettlement } from '../src/settlement.js';

seatOutlives((check) => {
  failsOnceAndForEver(check, ['close sweep', 'close sweep the entries of a round', 'door sweep']);
  // each round is tried twice, then one of them every half second: a sweep that tried them all every 100 ms made 4,000 tries
  check('a long lock', ({ tries, ...got }) => {
    assert.deepEqual(got, { exit: 0, closed: 200, said: 1 });
    assert.ok(tries >= 400 && tries <= 420, `${tries} closes of 200 rounds in 2 s`);
  });
});

test('a pass that fails says it once an hour for each place and fault, and nothing after the shutdown', async () => {
  const lines = [];
  let at = 0, stopped = false, fault = 'round 12ab is locked', back = 0;
  const { pass } = timerPasses({ stopped: () => stopped, say: (line) => lines.push(line), now: () => at });
  const sweep = pass('sweep', () => { throw new Error(fault); }, { threw: () => { back++; } });
  const asks = pass('asks', async () => { throw new Error(fault); });
  sweep(); sweep();
  assert.equal(lines.length, 1);
  fault = 'round 34cd is locked';   // the same fault at another round
  sweep();
  await asks(); await asks();
  assert.equal(lines.length, 2, 'the other place says its own');
  fault = 'disk I/O error';
  sweep();
  fault = 'round 12ab is locked';
  sweep();
  assert.equal(lines.length, 3, 'faults that take turns fill no log');
  at = 3600000;
  sweep();
  assert.equal(lines.length, 4);
  assert.equal(back, 6, 'each pass that threw puts back what it had taken');
  stopped = true;
  sweep(); await asks();
  assert.deepEqual([lines.length, back], [4, 6]);
  stopped = false;
  assert.equal(await pass('adds', async (a, b) => a + b)(2, 3), 5);
});

test('a pass that fails names its round and the first line of its stack that is ours', async () => {
  const lines = [];
  const { pass, failed } = timerPasses({ stopped: () => false, say: (line) => lines.push(line) });
  const thrown = (message, ...stack) => Object.assign(new Error(message), { stack: [`Error: ${message}`, ...stack].join('\n') });
  const e = thrown('locked', '    at get (node:internal/sqlite.js:1:2)', '    at x (file:///seat/node_modules/a/b.js:3:4)', '    at Round.close (file:///seat/src/round.js:2804:10)', '    at file:///seat/src/server.js:9:1');
  await pass('sweep', async () => { throw e; }, { of: (rid) => rid })('ab'.repeat(32));
  pass('asks', () => { throw thrown('full', '    at file:///seat/src/server.js:9:1'); })();
  failed('walk', thrown('gone'), 'cd'.repeat(32));
  assert.deepEqual(lines, [
    '[timer] sweep abababababababab: locked (round.js:2804) - goes on with its next pass',
    '[timer] asks: full (server.js:9) - goes on with its next pass',
    '[timer] walk cdcdcdcdcdcdcdcd: gone - goes on with its next pass',
  ]);
});

test('a shutdown inside a pass: its failure is not said and nothing is put back', async () => {
  const lines = [];
  let stopped = false, back = 0;
  const { pass } = timerPasses({ stopped: () => stopped, say: (line) => lines.push(line) });
  await pass('sweep', async () => { stopped = true; throw new Error('database is not open'); }, { threw: () => { back++; } })();
  assert.deepEqual([lines, back], [[], 0]);
});

test('a settlement this seat was handed is asked of the federation again when its row did not read', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const seat = Object.assign(Object.create(LockSettlement.prototype), { planRetries: new Map(), retryTimers: new Set() });
    let reads = 0, fails = 1;
    const asked = [];
    seat.round = { lockSettlement: () => { reads++; if (reads <= fails) throw new Error('database is locked'); return { state: 'SUBMITTING' }; } };
    seat.settle = async (rid) => { asked.push(rid); return { ok: true }; };
    const pass = () => mock.timers.tick(2000);
    seat.confirmSoon(new Uint8Array(32).fill(7));
    pass(); assert.deepEqual([reads, asked.length], [1, 0]);
    pass(); pass(); assert.deepEqual([reads, asked.length], [2, 1], 'asked on the next pass, once');
    fails = Infinity;
    seat.confirmSoon(new Uint8Array(32).fill(8));
    for (let i = 0; i < 100; i++) pass();
    assert.equal(reads, 62, 'a row that never reads is given up after 60 passes');
  } finally { mock.timers.reset(); }
});
