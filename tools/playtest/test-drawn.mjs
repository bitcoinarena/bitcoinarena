// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// owner 2026-12-20: the play test starts once every seat has drawn its committees (3 min after the last start), not after a fixed 15 min.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { due, drawnAll, CFG } from './daily.mjs';
const T = (hm) => Date.parse(`2026-12-20T${hm}:00Z`);
const cfg = { ...CFG, rollSettleMs: 15 * 60000, drawnSettleMs: 3 * 60000, skipMaxMs: 2 * 3600000, loadMax: 19 };
const starts = Array.from({ length: 14 }, () => T('18:00')); starts[13] = T('19:03');
const st = { lastDailyDay: '2026-12-20', rollSeenMs: T('18:00') };
test('all seats drawn: runs 3 min after the last start', () => {
  const d = due({ nowMs: T('19:07'), state: st, starts, cfg, drawn: true });
  assert.equal(d.run, true); assert.equal(d.trigger, 'roll');
});
test('not drawn yet: skipped until 15 min', () => {
  assert.equal(due({ nowMs: T('19:07'), state: st, starts, cfg, drawn: false }).run, false);
  assert.equal(due({ nowMs: T('19:19'), state: st, starts, cfg, drawn: false }).run, true);
});
test('drawn but the last start is under 3 min ago: skipped', () => {
  assert.equal(due({ nowMs: T('19:05'), state: st, starts, cfg, drawn: true }).run, false);
});
test('drawnAll: every seat answered and has >= 90 % of the best', () => {
  assert.equal(drawnAll([275, 270, 260]), true);
  assert.equal(drawnAll([275, 0, 275]), false);
  assert.equal(drawnAll([275, null, 275]), false);
  assert.equal(drawnAll([0, 0]), false);
});
