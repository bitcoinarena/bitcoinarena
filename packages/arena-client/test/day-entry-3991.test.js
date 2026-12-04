// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DAY ROUND'S ENTRY AS THE LOGIN PAGE MAKES IT (kanban #3991, #3926 step 6, the day round of #3990): the lowest attempt this player has not played,
// its run from now plus the hand-over's lead and never before the player's last run ended; refused in words before the entries open, after they
// close, with every attempt played, or with no level held yet. And the page's bundle carries it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dayEntryOf, dayGameOf, DAY_JOIN_LEAD_MS } from '../src/day-entry.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';

const START = Date.UTC(2026, 11, 4);
const ME = 'aa'.repeat(32), OTHER = 'bb'.repeat(32);
const day = { start: new Date(START).toISOString(), entryOpen: new Date(START + 3600000).toISOString(), entryClose: new Date(START + 86400000 - 400000).toISOString(), attempts: 3, runTicks: 10800 };
const board = (runs, level = { seed: 1 }) => ({ day, level, runs });
const ticksAt = (ms) => Number(ticksForMs(BigInt(ms)).ticks);

test('#3991 the first attempt: index 0, its run the lead from now', () => {
  const now = START + 5 * 3600000;
  const p = dayEntryOf({ board: board([{ player: OTHER, attempt: 0, joinTick: 100 }]), playerHex: ME, startMs: START, nowMs: now });
  assert.deepEqual(p, { ok: true, attempt: 0, joinTick: ticksAt(now - START + DAY_JOIN_LEAD_MS), attempts: 3, runTicks: 10800 });
});

test('#3991 the next attempt: the lowest not played, never before the last run ended', () => {
  const now = START + 5 * 3600000, t = ticksAt(now - START);
  // attempt 0 played long ago, 2 still running (it ends after now + the lead): index 1, joining at 2's end
  const runs = [{ player: ME, attempt: 0, joinTick: 1000 }, { player: ME, attempt: 2, joinTick: t - 100 }];
  const p = dayEntryOf({ board: board(runs), playerHex: ME.toUpperCase(), startMs: START, nowMs: now });
  assert.deepEqual([p.ok, p.attempt, p.joinTick], [true, 1, t - 100 + 10800]);
});

test('#3991 refused in words: before the entries open, after they close, all attempts played, no level held', () => {
  assert.match(dayEntryOf({ board: board([]), playerHex: ME, startMs: START, nowMs: START + 60000 }).why, /entries open at 01:00 UTC/);
  assert.match(dayEntryOf({ board: board([]), playerHex: ME, startMs: START, nowMs: START + 86400000 - 410000 }).why, /entries are closed/);
  const all = [0, 1, 2].map((a) => ({ player: ME, attempt: a, joinTick: 10 }));
  assert.equal(dayEntryOf({ board: board(all), playerHex: ME, startMs: START, nowMs: START + 7200000 }).why, 'you played all 3 attempts of today\'s round');
  assert.match(dayEntryOf({ board: board([], null), playerHex: ME, startMs: START, nowMs: START + 7200000 }).why, /level/);
  assert.equal(dayEntryOf({ board: null, playerHex: ME, startMs: START }).ok, false);
});

test('#3991 a day game is one whose manifest names a DAY duty shape; the page bundle carries both', () => {
  assert.equal(dayGameOf({ duty: [{ kind: 4 }] }), true);
  assert.equal(dayGameOf({ duty: [{ kind: 1 }] }), false);
  assert.equal(dayGameOf(null), false);
  const dist = readFileSync(new URL('../dist/arena-client.js', import.meta.url), 'utf8');
  assert.match(dist, /dayEntryOf: dayEntryOf, dayGameOf: dayGameOf/);
});
