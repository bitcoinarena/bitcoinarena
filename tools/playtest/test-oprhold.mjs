// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { oprHoldMs } from './daily.mjs';
test('Orange Pill Run waits for its day`s entries (open 00:10Z)', () => {
  assert.equal(oprHoldMs(Date.parse('2026-12-21T00:03:56Z')), 7 * 60000 + 4000);
  assert.equal(oprHoldMs(Date.parse('2026-12-20T23:59:00Z')), 12 * 60000);
  assert.equal(oprHoldMs(Date.parse('2026-12-21T00:11:00Z')), 0);
  assert.equal(oprHoldMs(Date.parse('2026-12-20T21:00:00Z')), 0);
});
