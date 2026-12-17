// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER'S PLAYTEST 2026-12-13 (kanban #4888): an Orange Pill Run entry said "too few of the round's nodes said its day" every time - the
// lobby asked all 63 nodes it knows (one node often twice, at its public host and its tailnet path) and counted the majority over all of them;
// and the Leaderboard and Settings screens showed the Shop button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dayEntryOf } from '../src/day-entry.js';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#4888 the day board: one board per node, the majority over the round\'s seats', () => {
  assert.match(html, /oneEach = got\.boards\.filter\(\(b\) => \{ const k = String\(b && b\.node \|\| ''\);/);
  assert.match(html, /const roundSeats = Number\(round\.gameVerifySlots\) > 0 \? Number\(round\.gameVerifySlots\) : nodes\.length;/);
  assert.match(html, /ARENACLIENT\.dayEntryOf\(\{ boards: oneEach, seats: roundSeats,/);
  // 7 seats, 7 agreeing boards: an entry (63 asked, 14 answering, said "too few" before)
  const now = Date.parse('2026-12-13T12:00:00Z'), start = Date.parse('2026-12-13T00:00:00Z');
  const day = { attempts: 3, runTicks: 600, entryOpen: '2026-12-13T00:10:00.000Z', entryClose: '2026-12-13T23:50:00.000Z' };
  const boards = Array.from({ length: 7 }, (_, i) => ({ node: String(i).repeat(64).slice(0, 64), day, level: { ok: true }, runs: [] }));
  assert.equal(dayEntryOf({ boards, seats: 63, playerHex: 'ab'.repeat(32), startMs: start, nowMs: now }).ok, false, 'over all 63: too few');
  assert.equal(dayEntryOf({ boards, seats: 7, playerHex: 'ab'.repeat(32), startMs: start, nowMs: now }).ok, true, 'over the round\'s 7 seats: taken');
});

test('#4888 no Shop button on the Leaderboard and Settings screens', () => {
  assert.match(html, /body:has\(#arena-season\.show\) #arena-shop-go,[^{]*#arena-settings[^{]*\{ display: none !important; \}/);
});
