// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5112 (second fix, 2026-12-18): live, the drawn seats' readings still had 40-70 s gaps about six times an hour after the read got
// its own timer. Up or Down 19:15Z (db3aef44): the 7 drawn attestors were the seats s1-s7; s5, s6 and s7 had a gap over READ_GAP_MS inside
// one of the two averages, signed nothing, 4 of 5 words, VOID. One read in flight at a time: a read that hangs, or a rising market's source
// run awaited inside read() (up to 3 reads of 30 s), held every tick after it. Now a read gives up after READ_DEADLINE_MS and takes the
// seat's own feed reading (at most READ_MS old), and the sources run on their own timer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawnAttestor, drawnTimers, READ_GAP_MS, READ_MS } from '../src/drawn-attestor.js';

/** Timers that tick only when the test says so; each tick moves the clock by READ_MS. */
function manualTimers(clock) {
  const ticks = [];
  return {
    ticks,
    setTimer: (fn) => { const t = { fn, cleared: false }; ticks.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    tick: async (waitMs = 0) => {
      clock.t += READ_MS;
      for (const t of ticks) if (!t.cleared) t.fn();
      await new Promise((r) => setTimeout(r, waitMs));
      await new Promise((r) => setImmediate(r));
    },
  };
}
const maxGap = (samples) => samples.reduce((m, s, i) => (i ? Math.max(m, Number(s.atMs - samples[i - 1].atMs)) : m), 0);
const base = (clock, extra = {}) => ({ verify: () => true, selfKey: 'aa'.repeat(32), sign: () => new Uint8Array(64), attestorsFor: () => null,
  peersFor: () => [], due: () => [], hold: async () => false, now: () => clock.t, ...extra });

test('#5112 a rising market\'s source run that hangs does not hold the price reading', async () => {
  const clock = { t: 1_000_000 };
  const window = { startMs: BigInt(clock.t), endMs: BigInt(clock.t + 900_000) };
  const r = { roundId: new Uint8Array(32).fill(7), window, source: { kind: 1, rule: 3 }, outcomes: ['Up', 'Down'] };
  let sourceRuns = 0;
  const a = new DrawnAttestor(base(clock, {
    readPrice: async () => 4_500_000,
    opening: () => [r],
    runSource: () => { sourceRuns++; return new Promise(() => {}); },   // a source that never answers
  }));
  const m = manualTimers(clock);
  const timers = drawnTimers(a, { everyMs: READ_MS, setTimer: m.setTimer, clearTimer: m.clearTimer });
  for (let i = 0; i < 8; i++) await m.tick();   // 80 s
  timers.stop();
  console.log(`source runs ${sourceRuns}, readings ${a.samples.length}, longest gap ${maxGap(a.samples) / 1000} s`);
  assert.ok(a.samples.length >= 7, `a reading every tick while the source hangs (got ${a.samples.length} in 8 ticks)`);
  assert.ok(maxGap(a.samples) <= READ_GAP_MS, `no gap over ${READ_GAP_MS / 1000} s (got ${maxGap(a.samples) / 1000} s)`);
  assert.equal(sourceRuns, 1, 'one source run in flight at a time');
});

test('#5112 a read that hangs is given up and the seat\'s own fresh feed reading taken: no gap over READ_GAP_MS', async () => {
  const clock = { t: 2_000_000 };
  let reads = 0;
  const logs = [];
  const a = new DrawnAttestor(base(clock, {
    // the venue hangs from the 3rd read to the 8th (50 s), then answers again
    readPrice: () => { reads++; return reads >= 3 && reads <= 8 ? new Promise(() => {}) : Promise.resolve(4_500_000 + reads); },
    readLatest: () => ({ cents: 4_499_000, atMs: clock.t - 2000 }),   // the feed's own read of the same venue, 2 s old
    readDeadlineMs: 20,
  }));
  const m = manualTimers(clock);
  const timers = drawnTimers(a, { everyMs: READ_MS, log: (x) => logs.push(x), setTimer: m.setTimer, clearTimer: m.clearTimer });
  for (let i = 0; i < 10; i++) await m.tick(40);
  timers.stop();
  console.log(`reads ${reads}, readings ${a.samples.length}, longest gap ${maxGap(a.samples) / 1000} s; log: ${logs.join(' | ')}`);
  assert.equal(a.samples.length, 10, 'a reading on every tick');
  assert.ok(maxGap(a.samples) <= READ_GAP_MS);
  assert.equal(logs.filter((l) => l.includes('this seat\'s own feed reading taken instead')).length, 1, 'the failure said once, not per tick');
  assert.equal(logs.filter((l) => l.includes('answered again after 6 failed read(s)')).length, 1, 'and its end said once');
});

test('#5112 the fallback is only this seat\'s fresh feed reading, never one older than READ_MS or older than the last sample', async () => {
  const clock = { t: 3_000_000 };
  let latest = null;
  const a = new DrawnAttestor(base(clock, { readPrice: async () => { throw new Error('timeout'); }, readLatest: () => latest }));
  latest = { cents: 4_500_000, atMs: clock.t - READ_MS - 1 };
  let got = await a.readSample();
  assert.equal(got.ok, false, 'a feed reading over READ_MS old is not taken');
  assert.equal(a.samples.length, 0);
  latest = { cents: 4_500_000, atMs: clock.t - 3000 };
  got = await a.readSample();
  assert.deepEqual([got.ok, got.from], [true, 'feed']);
  assert.equal(a.samples[0].atMs, BigInt(clock.t - 3000), 'taken at the feed reading\'s own time');
  got = await a.readSample();   // the same feed reading again: not added twice
  assert.equal(a.samples.length, 1);
  latest = null;
  got = await a.readSample();
  assert.equal(got.ok, false);
  assert.match(got.why, /the read failed: timeout/);
});
