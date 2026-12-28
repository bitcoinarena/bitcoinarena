// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6901: the seats' time of a hosted game (hosted.js seatsClock), in the two orders of events a phone brings: it slept and the first ask after waking got no
// answer; and an ask sent before the sleep answers after the one sent after it. And a run that has begun is not set back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HOSTED = (() => { const W = {}; new Function('window', 'globalThis', 'document', readFileSync(new URL('../../../tools/hosted-games/hosted.js', import.meta.url), 'utf8'))(W, W, undefined); return W.ARENA_HOSTED; })();
const T0 = 1_796_083_200_000, SLEEP = 300_000, OF = 7;
const tick = () => new Promise((ok) => setImmediate(ok));

/** A phone: `count` is what performance.now() says (it stands still while the phone sleeps), the device's and the seats' clocks run on. */
function phone({ deviceOff = 0 } = {}) {
  const p = { count: 0, awake: 0, slept: 0, begun: false, asks: [], waits: [] };
  p.seats = () => T0 + p.awake + p.slept;
  p.D = class extends Date { static now() { return p.seats() + deviceOff; } };
  p.run = (ms) => { p.count += ms; p.awake += ms; };
  p.sleep = (ms) => { p.slept += ms; };
  // each ask waits for the test: answer() gives all seven seats' times as they were when it was sent, none() ends it without one
  const ask = (give) => new Promise((done) => { const zero = p.seats() - p.count;
    p.asks.push({ answer: () => { for (let n = 1; n <= OF; n++) give({ node: String(n), at: zero, trip: 10 }); done(); }, none: () => done() }); });
  p.clock = HOSTED.seatsClock(p.D, () => p.count, ask, OF, () => {}, (f, ms) => p.waits.push({ f, ms }), () => p.begun);
  p.off = () => p.D.now() - p.seats();
  return p;
}

test('#6901 after a sleep the first ask gets no answer: the page asks again, and takes the seats\' time when they answer', async () => {
  const p = phone(); p.asks[0].answer(); await tick();
  p.run(10_000); p.sleep(SLEEP);
  p.clock.look(); await tick();
  assert.equal(p.asks.length, 2, 'asked on waking');
  p.asks[1].none(); await tick();
  assert.ok(p.waits.length >= 1, 'a new ask is set');
  p.waits.at(-1).f(); await tick();
  assert.equal(p.asks.length, 3, 'asked again after no answer');
  p.asks[2].answer(); await tick();
  assert.ok(Math.abs(p.off()) < 2_000, `the page is ${p.off() / 1000} s off the seats`);
});

test('#6901 an ask sent before the sleep answers after the one sent after it: it undoes nothing', async () => {
  const p = phone({ deviceOff: -60_000 });   // the device is a minute behind, its first answers are slow
  p.run(1_000); p.sleep(SLEEP);
  p.clock.look(); await tick();
  assert.equal(p.asks.length, 2);
  p.asks[1].answer(); await tick();
  assert.ok(Math.abs(p.off()) < 2_000, `corrected: ${p.off()}`);
  p.asks[0].answer(); await tick();
  assert.ok(Math.abs(p.off()) < 2_000, `the old answer took it back: ${p.off() / 1000} s off`);
});

test('#6901 once the run has begun the clock is not set back; forward it still is', async () => {
  const ahead = phone({ deviceOff: 60_000 }); ahead.begun = true; ahead.asks[0].answer(); await tick();
  assert.ok(ahead.off() > 50_000, `set back in mid-run: ${ahead.off()}`);
  const behind = phone({ deviceOff: -60_000 }); behind.begun = true; behind.asks[0].answer(); await tick();
  assert.ok(Math.abs(behind.off()) < 2_000, `${behind.off()}`);
});

test('#6901 the run has begun only once a seat took a mark of it: no state the page reaches by its own clock counts', () => {
  for (const [step, extra] of [['entered', { move: 1 }], ['running', { joinTick: 1 }], ['ready', {}], ['sent', { from: 0, to: 60, receipts: 0 }], ['sent', undefined]]) assert.equal(HOSTED.beganBy(step, extra), false, step);
  assert.equal(HOSTED.beganBy('sent', { from: 0, to: 60, receipts: 5 }), true);
});
