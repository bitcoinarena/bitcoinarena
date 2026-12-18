// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5539 (daily play test 2026-12-18, Orange Pill Run free): "the node refused the entry: that entry joins at tick 2565970, and the round's
// clock is at 2566536: a run starts where the round is". The login page planned the day entry's join tick (the clock + DAY_JOIN_LEAD_MS) right
// after the /day-board read, then made the client, opened the round, made the session key and the round key's consent - the entry reached the
// seat ~40 s after the plan, past the 20 s lead and the seat's 10 s slack. Now the join tick is taken from the round's clock again right before
// the entry goes out (never before the plan's: one run at a time), and once more after a seat refused it for the clock (a refused entry is held
// by no seat, so the same attempt is free).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dayEntryOf, freshJoinTick, dayClockRefusal, DAY_JOIN_LEAD_MS } from '../src/day-entry.js';
import { dayEntryFits, ticksGone } from '../../arena-protocol/src/day-round.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const SLACK_MS = 10000n;   // arena-node round.js LATE_ENTRY_TICK_SLACK_MS
const startMs = Date.parse('2026-12-18T00:00:00Z');
const me = 'ab'.repeat(32);
const board = () => ({ node: 'cd'.repeat(32), level: { seed: 1 }, day: { attempts: 3, runTicks: 7200, entryOpen: '2026-12-18T00:00:00.000Z', entryClose: '2026-12-18T23:00:00.000Z' }, runs: [] });
const day = { startMs: BigInt(startMs), entryOpenMs: BigInt(startMs), entryCloseMs: BigInt(Date.parse('2026-12-18T23:00:00Z')), attempts: 3, runTicks: 7200 };

test('#5539 the plan made at the board read is refused when the entry goes out 40 s later (the measured case)', () => {
  const planAt = Date.parse('2026-12-18T11:52:15Z');
  const plan = dayEntryOf({ boards: [board(), board(), board()], seats: 3, playerHex: me, startMs, nowMs: planAt });
  assert.equal(plan.ok, true);
  const postAt = planAt + 40000;
  const stale = dayEntryFits({ day, entry: { attempt: plan.attempt, joinTick: plan.joinTick }, nowMs: postAt, slackMs: SLACK_MS });
  assert.equal(stale.ok, false);
  assert.match(stale.why, /the round's clock is at/);
  // the join tick taken again from the clock at the post is taken
  const fresh = freshJoinTick({ joinTick: plan.joinTick, startMs, nowMs: postAt });
  assert.ok(fresh > plan.joinTick);
  assert.equal(dayEntryFits({ day, entry: { attempt: plan.attempt, joinTick: fresh }, nowMs: postAt, slackMs: SLACK_MS }).ok, true);
  // and still taken by a seat that sees it 25 s later (the lead and the slack)
  assert.equal(dayEntryFits({ day, entry: { attempt: plan.attempt, joinTick: fresh }, nowMs: postAt + 25000, slackMs: SLACK_MS }).ok, true);
});

test('#5539 freshJoinTick: the clock now plus the lead, never before the plan (one run at a time)', () => {
  const now = startMs + 3600000;
  assert.equal(freshJoinTick({ joinTick: 0, startMs, nowMs: now }), Number(ticksForMs(BigInt(3600000 + DAY_JOIN_LEAD_MS)).ticks));
  assert.equal(freshJoinTick({ joinTick: 9e6, startMs, nowMs: now }), 9e6, 'the player\'s last run ends later: the plan stands');
  assert.equal(freshJoinTick({ joinTick: 5, startMs, nowMs: startMs - 60000 }), 5, 'before the start: the plan stands');
  assert.ok(freshJoinTick({ joinTick: 0, startMs, nowMs: now }) >= ticksGone(startMs, now));
});

test('#5539 dayClockRefusal: only the seat\'s clock refusal is asked again', () => {
  assert.equal(dayClockRefusal('the node refused the entry: that entry joins at tick 2565970, and the round\'s clock is at 2566536: a run starts where the round is'), true);
  assert.equal(dayClockRefusal('the node refused the entry: that player already holds attempt 0 of this day round'), false);
  assert.equal(dayClockRefusal(undefined), false);
});

test('#5539 the login page takes the join tick again before the post and once after a clock refusal; the bundle exports both', () => {
  const go = PAGE.slice(PAGE.indexOf('window.ARENA_HOSTED_GO = async'), PAGE.indexOf('window.ARENA_HOSTED_LOOK = async'));
  assert.match(go, /ARENACLIENT\.freshJoinTick\(/);
  assert.match(go, /ARENACLIENT\.dayClockRefusal\(/);
  const fresh = go.indexOf('ARENACLIENT.freshJoinTick('), join = go.indexOf('await client.join(');
  assert.ok(fresh > 0 && join > fresh, 'the join tick is taken again before the entry goes out');
  assert.match(BUNDLE, /freshJoinTick: freshJoinTick/);
  assert.match(BUNDLE, /dayClockRefusal: dayClockRefusal/);
});
