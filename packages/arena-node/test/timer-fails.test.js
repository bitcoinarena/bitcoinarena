// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED STORE READ ENDS NO TIMER OF A SEAT (kanban #6881). Measured before (#6124): one read of a locked store that threw inside a timer's pass
// ended the seat's process. At each place the read fails once, and for ever: the seat lives, says it once, and does the work once it can.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';
import { timerPasses } from '../src/timer-pass.js';
import { LockSettlement } from '../src/settlement.js';

const PLACES = ['close sweep', 'close sweep the entries of a round', 'door sweep', 'winnings', 'late winnings', 'late settlement', 'settlement recovery', 'attested sweep', 'served-file gossip',
  'pocket-ticket gossip', 'assign posted rounds', 'assign posted rounds the claim key', 'claim key run', 'series file',
  'return to the census', 'first-mark re-offer', 'cancel READY', 'one posting a day'];
const lives = { exit: 0, others: 1, said: 1, alive: true, afterClose: 0 };
const once = { ...lives, threw: 1, done: 1 }, forEver = { ...lives, threw: true, done: 0 };

eachInItsProcess('a seat outlives a timer\'s pass that fails', (check) => {
  for (const place of PLACES) {
    check(`${place}, once`, (got) => assert.deepEqual(got, once));
    check(`${place}, for ever`, (got) => assert.deepEqual(got, forEver));
  }
  // each round is tried twice, then one of them every half second: a sweep that tried them all every 100 ms made 4,000 tries
  check('a long lock', ({ tries, ...got }) => {
    assert.deepEqual(got, { exit: 0, closed: 200, said: 1 });
    assert.ok(tries >= 400 && tries <= 410, `${tries} closes of 200 rounds in 2 s`);
  });
  // `marked`: the round it threw at is kept for the next start too, and a list not read through keeps no mark
  check('the start\'s walk, once', (got) => assert.deepEqual(got, { ...once, marked: 2 }));
  check('the start\'s walk, for ever', (got) => assert.deepEqual(got, { ...forEver, marked: 2 }));
  check('the start\'s walk its list, once', (got) => assert.deepEqual(got, { ...once, marked: 2 }));
  check('the start\'s walk its list, for ever', (got) => assert.deepEqual(got, { ...forEver, marked: 0 }));
}, './timer-fails-child.js');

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
