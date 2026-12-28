// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5968: A HOSTED ROUND'S JOIN TICK COVERS THE HAND-OVER AND THE GAME'S LOAD.
//
// Measured on the daily play test 2026-12-20, Next Block paid round d56865a0 (protocol 41, a late-join series round, start 08:03:00Z):
// the login page made the entry at 08:02:56.9Z with join tick 0 (lateJoinTick: now + 3 s was still before the start). The player was then
// handed to the hoster, Unity loaded there (08:03:19Z) and the run's first tick went out ~08:03:31.5Z - 34.6 s after the entry. Every seat's
// door (start + join tick + 900-tick start deadline + 5 s grace = 08:03:20Z) had signed the entry FORFEIT at 08:03:25Z, before its first batch.
// The page's 3 s lead is the in-page session's; a hosted round's run starts only after the hand-over and the game's load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lateJoinTick } from '../src/late-join.js';
import { handoffHostedRound } from '../src/handoff.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

// The page's own statements that choose the join tick, run as the page runs them.
function pageLate({ round, nowMs }) {
  const at = HTML.indexOf('const late = keptEntry ');
  assert.ok(at > 0, 'the page chooses the join tick in one statement');
  const from = HTML.lastIndexOf('\n', HTML.lastIndexOf('// A LATE ENTRY JOINS AT THE ROUND\'S TICK', at));
  const to = HTML.indexOf(';', HTML.indexOf('lateJoinTick(', at)) + 1;
  const body = HTML.slice(from, to);
  const ARENACLIENT = { lateJoinTick, handoffHostedRound };
  const fn = new Function('ARENACLIENT', 'named', 'keptEntry', 'back', 'Date', `${body}\nreturn late;`);
  return fn(ARENACLIENT, { round }, null, null, { now: () => nowMs });
}

const START = 1797753780000;                       // 2026-12-20T08:03:00Z
const round = (protocolVersion) => ({ protocolVersion, seriesId: new Uint8Array(32).fill(7), startTimeMs: BigInt(START),
  entryCloseMs: BigInt(START + 45000), blockTicks: 4920 });
const ENTRY_AT = START - 3112;                     // 08:02:56.888Z, the entry's arrival at the host seat
const FIRST_TICK_AT = START + 31500;               // the run's first tick, measured in the hosted client's log
const GRACE_MS = 5000;                             // server.js DOOR_GRACE_MS
const doorOf = (joinTick) => START + Number(msForTicks(joinTick).ms) + Number(msForTicks(START_DEADLINE_TICKS).ms) + GRACE_MS;

test('#5968: a hosted round entered 3 s before its start joins at a tick its run can reach before the door', () => {
  const late = pageLate({ round: round(41), nowMs: ENTRY_AT });
  assert.ok(late.joinTick > 0, `joined at tick ${late.joinTick}: the hand-over and the game's load run past the start`);
  // the measured run: its first tick at start + 31.5 s; a first mark goes a few seconds after it (the quorum wait alone is 3 s)
  assert.ok(doorOf(late.joinTick) >= FIRST_TICK_AT + 10000,
    `the door at ${new Date(doorOf(late.joinTick)).toISOString()} leaves the run that started at ${new Date(FIRST_TICK_AT).toISOString()} no time for its first mark`);
  // and the run still ends with the round's: a late joiner has less time, never more
  assert.ok(late.joinTick < 4920);
});

test('#5968: a hosted round entered well before its start still joins at tick 0', () => {
  assert.equal(pageLate({ round: round(41), nowMs: START - 60000 }).joinTick, 0);
});

test('#5968: a round played in this page keeps the in-page session lead', () => {
  const late = pageLate({ round: round(39), nowMs: ENTRY_AT });
  assert.deepEqual(late, lateJoinTick(round(39), ENTRY_AT));
  assert.equal(late.joinTick, 0);
});
