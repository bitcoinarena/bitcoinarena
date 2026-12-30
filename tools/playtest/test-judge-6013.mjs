// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { judgePlayed } from './lib.mjs';
const over = 'run over (FINISHING the core said MISSED at tick 4920)';
test('#6013 FAILED that matches the core (MISSED) is a played, settled round', () => {
  assert.equal(judgePlayed({ outcome: 'FAILED', signers: 6 }, { over, ticks: 4920 }).ok, true);
  assert.equal(judgePlayed({ outcome: 'DELIVERED' }, { ticks: 10 }).ok, true);
});
test('#6013 FORFEIT, or FAILED without the core word, stays red', () => {
  assert.equal(judgePlayed({ outcome: 'FORFEIT', signers: 7 }, { over, ticks: 4920 }).ok, false);
  assert.equal(judgePlayed({ outcome: 'FAILED', signers: 7 }, { over: null, ticks: 4920 }).ok, false);
  assert.equal(judgePlayed({ outcome: 'FAILED', signers: 7 }, { over, ticks: 0 }).ok, false);
});
