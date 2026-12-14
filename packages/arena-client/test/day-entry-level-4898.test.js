// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4898 (measured 2026-12-14 10:2xZ, Orange Pill Run day round d1d716af): the page asked 14 seats for /day-board; the 7 drawn named the day
// and its level, the 7 old-Mac seats not drawn named the day with no level. dayEntryOf counted 14 asked, needed 8 with a level, and refused every
// entry "the round's nodes do not hold the day's level yet". A board without the level does not outvote the boards that hold it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayEntryOf } from '../src/day-entry.js';

const now = Date.UTC(2026, 11, 14, 10, 20), START = Date.UTC(2026, 11, 14);
const day = { start: new Date(START).toISOString(), entryOpen: new Date(START + 600000).toISOString(), entryClose: new Date(START + 86400000 - 210000).toISOString(), attempts: 5, runTicks: 10800 };
const level = { seed: 1030396768, levelHash: 'ab'.repeat(32), candles: [1, 2, 3] };
const ME = 'aa'.repeat(32);

test('#4898 seven drawn seats with the level and seven undrawn without it: the entry is planned', () => {
  const boards = [...Array.from({ length: 7 }, () => ({ day, level, runs: [] })), ...Array.from({ length: 7 }, () => ({ day, level: null, runs: [] }))];
  const plan = dayEntryOf({ boards, seats: 7, playerHex: ME, startMs: START, nowMs: now });
  assert.equal(plan.ok, true, plan.why);
  assert.equal(plan.attempt, 0);
});

test('#4898 still refused when only a minority of the round\'s seats hold the level', () => {
  const boards = [...Array.from({ length: 3 }, () => ({ day, level, runs: [] })), ...Array.from({ length: 4 }, () => ({ day, level: null, runs: [] }))];
  const plan = dayEntryOf({ boards, seats: 7, playerHex: ME, startMs: START, nowMs: now });
  assert.equal(plan.ok, false);
});

test('#4898 no board with a level: refused in words', () => {
  const plan = dayEntryOf({ boards: Array.from({ length: 7 }, () => ({ day, level: null, runs: [] })), seats: 7, playerHex: ME, startMs: START, nowMs: now });
  assert.equal(plan.ok, false);
  assert.match(plan.why, /level/);
});
