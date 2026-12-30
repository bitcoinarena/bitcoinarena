// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { due, afterRun, CFG } from './daily.mjs';
const M = 60000, T0 = Date.UTC(2026, 11, 20, 20, 0);
const cfg = { ...CFG, dailyAt: '99:99' };
const up = [T0 - 300 * M, T0 - 300 * M];
const base = { lastDailyDay: '2026-12-20', rollSeenMs: T0 - 300 * M, pageHash: 'p' };
test('all green: all games again 15 min after the run ended, not before', () => {
  const st = { ...base, lastEndMs: T0, red: [], lastAllMs: T0 - 20 * M };
  assert.equal(due({ nowMs: T0 + 14 * M, state: st, starts: up, pageHash: 'p', cfg }).run, false);
  const d = due({ nowMs: T0 + 15 * M, state: st, starts: up, pageHash: 'p', cfg });
  assert.equal(d.run, true); assert.equal(d.trigger, 'cycle'); assert.equal(d.names, null);
});
test('one red: only the red ones every 15 min, all again after 1 h', () => {
  const st = { ...base, lastEndMs: T0, red: ['nextblock-paid'], lastAllMs: T0 - 20 * M };
  assert.deepEqual(due({ nowMs: T0 + 15 * M, state: st, starts: up, pageHash: 'p', cfg }).names, ['nextblock-paid']);
  assert.equal(due({ nowMs: T0 + 41 * M, state: st, starts: up, pageHash: 'p', cfg }).names, null);
});
test('a roll, the page or the daily run take all games; a roll still skips', () => {
  const st = { ...base, lastEndMs: T0, red: ['nextblock-paid'], lastAllMs: T0 - 20 * M };
  assert.equal(due({ nowMs: T0 + 16 * M, state: st, starts: [T0 - 300 * M, null], pageHash: 'p', cfg }).run, false);
  const d = due({ nowMs: T0 + 16 * M, state: st, starts: [T0 - 300 * M, T0 - 20 * M], pageHash: 'p', cfg });
  assert.equal(d.trigger, 'roll'); assert.equal(d.names, null);
});
test('afterRun: red = the failed ones; a red-only run that passes leaves nothing red; lastAll only for a full run', () => {
  let st = afterRun({}, { names: null, atMs: 1, endMs: 2, steps: [{ name: 'a', ok: true }, { name: 'b', ok: false }] });
  assert.deepEqual(st.red, ['b']); assert.equal(st.lastAllMs, 1); assert.equal(st.lastEndMs, 2);
  st = afterRun(st, { names: ['b'], atMs: 5, endMs: 9, steps: [{ name: 'b', ok: true }] });
  assert.deepEqual(st.red, []); assert.equal(st.lastAllMs, 1); assert.equal(st.lastEndMs, 9);
});
