// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5112 (owner 2026-12-20): no play test while seats roll - SKIPPED, then it starts by itself once every seat is up 15 min.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { due, CFG } from './daily.mjs';

const T = (hm) => Date.parse(`2026-12-20T${hm}:00Z`);
const cfg = { ...CFG, dailyAt: '00:20', rollSettleMs: 15 * 60000, skipMaxMs: 2 * 3600000, loadMax: 19 };
const seats14 = (ms) => Array.from({ length: 14 }, () => ms);

test('the default seat list holds the M seats too (a roll of M seats is seen)', () => {
  assert.equal(CFG.seats.length, 14);
  assert.ok(CFG.seats.some((s) => /mseat7\./.test(s)));
});

test('daily due while a seat started 5 min ago: SKIPPED, the day is not taken as done', () => {
  const starts = seats14(T('00:00')); starts[9] = T('00:20');
  const d = due({ nowMs: T('00:25'), state: { rollSeenMs: T('00:00') }, starts, cfg });
  assert.equal(d.run, false);
  assert.match(d.why, /^SKIPPED/);
  assert.notEqual(d.state.lastDailyDay, '2026-12-20');
});

test('daily due while a seat does not answer: SKIPPED', () => {
  const starts = seats14(T('00:00')); starts[3] = null;
  const d = due({ nowMs: T('00:25'), state: { rollSeenMs: T('00:00') }, starts, cfg });
  assert.equal(d.run, false);
  assert.match(d.why, /^SKIPPED/);
});

test('the page changed while a roll runs: SKIPPED, then runs once the seats are up 15 min', () => {
  const starts = seats14(T('10:00')); starts[13] = T('10:30');
  const st = { lastDailyDay: '2026-12-20', rollSeenMs: T('10:30'), pageHash: 'a', pageCandidate: 'b' };
  const d1 = due({ nowMs: T('10:35'), state: st, starts, pageHash: 'b', cfg });
  assert.equal(d1.run, false); assert.match(d1.why, /^SKIPPED \(page\)/);
  const d2 = due({ nowMs: T('10:46'), state: d1.state, starts, pageHash: 'b', cfg });
  assert.equal(d2.run, true); assert.equal(d2.trigger, 'page');
});

test('a roll of some seats: runs by itself after the last one is up 15 min, not before', () => {
  const starts = seats14(T('09:00'));
  for (const i of [7, 8, 9]) starts[i] = T(`10:0${i - 7}`);
  const st = { lastDailyDay: '2026-12-20', rollSeenMs: T('09:00') };
  const d1 = due({ nowMs: T('10:10'), state: st, starts, cfg });
  assert.equal(d1.run, false); assert.match(d1.why, /^SKIPPED \(roll\)/);
  const d2 = due({ nowMs: T('10:18'), state: d1.state, starts, cfg });
  assert.equal(d2.run, true); assert.equal(d2.trigger, 'roll');
  assert.equal(d2.state.rollSeenMs, T('10:02'));
  // owner 2026-12-20 cycle: the run ended 10:20 -> nothing due at 10:28 (next 10:35)
  const d3 = due({ nowMs: T('10:28'), state: { ...d2.state, lastEndMs: T('10:20'), red: [] }, starts, cfg });
  assert.equal(d3.run, false);
});

test('a seat down for more than 2 h does not block the play test for ever', () => {
  const starts = seats14(T('00:00')); starts[0] = null;
  const d = due({ nowMs: T('02:30'), state: { rollSeenMs: T('00:00'), skipSinceMs: T('00:25') }, starts, cfg });
  assert.equal(d.run, true); assert.equal(d.trigger, 'daily');
  assert.match(d.why, /running anyway/);
});
