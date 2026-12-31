// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4898 (measured 2026-12-14 10:2xZ, Orange Pill Run day round d1d716af): the page asked 14 seats for /day-board; the 7 drawn named the day
// and its level, the 7 old-Mac seats not drawn named the day with no level. dayEntryOf counted 14 asked, needed 8 with a level, and refused every
// entry "the round's nodes do not hold the day's level yet". A board without the level does not outvote the boards that hold it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as D from '../src/day-entry.js';
const { dayEntryOf, readDayBoards } = D;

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

// kanban #6092: the game starts a run only once receiptsNeeded(slots) seats hold the day's level - 5 of 7 (hosted-run.js readAgreedLevel). The page
// planned the entry on a majority (4), and the attempt was made for a game that never started.
const has = (i) => ({ node: i.toString(16).padStart(64, '0'), day, level, runs: [] }), lacks = (i) => ({ ...has(i), level: null });
const seven = [1, 2, 3, 4, 5, 6, 7];
const plan7 = (boards) => dayEntryOf({ boards, seats: 7, playerHex: ME, startMs: START, nowMs: now });
const NOT_HELD = /do not hold the day's level yet: try again in a minute/;

test('#6092 four of seven seats hold the level: refused in the level words, five: the entry is planned', () => {
  const four = plan7(seven.map((i) => (i <= 4 ? has(i) : lacks(i))));
  assert.equal(four.ok, false, 'the game needs five');
  assert.match(four.why, NOT_HELD);
  const five = plan7(seven.map((i) => (i <= 5 ? has(i) : lacks(i))));
  assert.equal(five.ok, true, five.why);
});

// seat i answers after after[i] ms; one not named never answers. The clock is the test's own: a limit costs no time
async function readOf(after) {
  let t = 0; const timers = [];
  const setTimer = (f, ms) => { const h = { at: t + ms, f }; timers.push(h); return h; }, clearTimer = (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); };
  const nodes = seven.map((i) => 'https://n' + i);
  const fetchJson = (url, waitMs) => new Promise((resolve) => {
    const i = Number(/n(\d)\//.exec(url)[1]), answers = after[i] !== undefined && after[i] <= waitMs;
    setTimer(() => resolve(answers ? has(i) : null), answers ? after[i] : waitMs);
  });
  const reading = readDayBoards({ nodes, roundIdHex: 'ab'.repeat(32), needBoards: 4, fetchJson, nowMs: () => t, setTimer, clearTimer });
  const turn = () => new Promise((r) => setImmediate(r));
  await turn();
  while (timers.length) { timers.sort((a, b) => a.at - b.at); const h = timers.shift(); t = h.at; h.f(); await turn(); }
  return reading;
}

test('#6092 the read: two silent seats cost nothing, a fifth level 2 s later is waited for, four levels alone take the limit and are then refused', async () => {
  const two = await readOf({ 1: 100, 2: 100, 3: 100, 4: 100, 5: 200 });
  assert.equal(two.ms, 200, 'ended at the fifth level, not at the limit');
  assert.equal(plan7(two.boards).ok, true);
  const late = await readOf({ 1: 100, 2: 100, 3: 100, 4: 100, 5: 2100 });
  assert.equal(late.ms, 2100);
  assert.equal(plan7(late.boards).ok, true);
  const few = await readOf({ 1: 100, 2: 100, 3: 100, 4: 100 });
  assert.equal(few.ms, D.DAY_BOARD_WAIT_MS);
  assert.match(plan7(few.boards).why || 'planned', NOT_HELD);
});

// the page's own read before the tap
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
async function ahead(levels) {
  const a = PAGE.indexOf('const dayBoardsKept = new Map();'), b = PAGE.indexOf('// the game is opened this long before the start deadline', a); assert.ok(a > 0 && b > a);
  const w = { ARENACLIENT: D, Date }; w.window = w; vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b) + '\nwindow.kept = dayBoardsKept;', w);
  const seats = seven.map((i) => 'https://n' + i);
  w.ARENA_DAY_BOARD_AHEAD('r', { gameVerifySlots: 7 }, seats, async (url) => { const i = Number(/n(\d)\//.exec(url)[1]); return levels.includes(i) ? has(i) : lacks(i); });
  await new Promise((r) => setImmediate(r));
  return w.kept.get('r').got;
}

test('#6092 the board read before the tap is kept only with five levels: with four it is read again at the tap', async () => {
  assert.equal(await ahead([1, 2, 3, 4]), null);
  assert.equal((await ahead([1, 2, 3, 4, 7])).boards.length, 5);
});
