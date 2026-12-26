// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4084: the day's posting paid 0.1 sat/vB (18-23 sat) and public testnet4 miners left it out for hours. The default is 2 sat/vB,
// raised to at most 8; duty_fee_rate / duty_max_fee_rate still override; every reader of ARENA_DUTY_FEE_RATE takes the same default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dutyFeeRates, DUTY_FEE_RATE_DEFAULT, DUTY_MAX_FEE_RATE_DEFAULT } from '../src/duty-day.js';

test('#4084 a day posting pays at least 2 sat/vB by default, raised to 8', () => {
  assert.ok(DUTY_FEE_RATE_DEFAULT >= 2);
  assert.deepEqual(dutyFeeRates({}), { feeRate: 2, maxFeeRate: 8 });
  assert.deepEqual(dutyFeeRates({ ARENA_DUTY_FEE_RATE: '3', ARENA_DUTY_MAX_FEE_RATE: '12' }), { feeRate: 3, maxFeeRate: 12 });
  // a raise never below the first rate
  assert.deepEqual(dutyFeeRates({ ARENA_DUTY_FEE_RATE: '10' }), { feeRate: 10, maxFeeRate: Math.max(10, DUTY_MAX_FEE_RATE_DEFAULT) });
});

test('#4084 no reader of ARENA_DUTY_FEE_RATE keeps the 0.1 sat/vB default', () => {
  for (const f of ['duty-poster.js', 'census-key-anchor.js', 'duty-day.js']) {
    const u = new URL(`../src/${f}`, import.meta.url);
    if (!existsSync(u)) continue;
    const src = readFileSync(u, 'utf8');
    assert.doesNotMatch(src, /ARENA_DUTY_FEE_RATE \|\| 0\.1|ARENA_DUTY_MAX_FEE_RATE \|\| 1\b|feeRate = 0\.1, maxFeeRate = 1\b/, f);
  }
});
