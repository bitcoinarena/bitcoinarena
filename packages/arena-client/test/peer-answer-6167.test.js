// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6167 (#6135): one node's malformed answer is left out, the others count.
// a22 s60-seat-opr #4 (P4, gap in #4678): the login page's day entry counts votes over every seat's unsigned GET /day-board. dayEntryOf reads
// String(day.entryOpen), Number(day.attempts), String(run.player) of each answer with no per-seat guard: one seat whose field does not turn into
// text or a number throws for all. SAFE: such a seat is no vote; six honest seats give the player the attempt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayEntryOf } from '../src/day-entry.js';

const START = 1796083200000, BAD = { toString: null, valueOf: null };
const day = { attempts: 5, runTicks: 10800, entryOpen: new Date(START).toISOString(), entryClose: new Date(START + 80000000).toISOString() };
const honest = (i) => ({ node: String(i).repeat(64), day, level: { seed: 1 }, runs: [{ player: 'cd'.repeat(32), attempt: 0, joinTick: 0 }] });
const ask = (bad) => { const boards = [1, 2, 3, 4, 5, 6].map(honest); boards.push(JSON.parse(JSON.stringify(bad(honest(7)))));
  return dayEntryOf({ boards, seats: 7, playerHex: '51'.repeat(32), startMs: START, nowMs: START + 3600000 }); };

test('control: a seat naming another day is outvoted', () => { assert.equal(ask((h) => ({ ...h, day: { ...h.day, attempts: 1 } })).ok, true); });
for (const [name, bad] of [['day.entryOpen', (h) => ({ ...h, day: { ...h.day, entryOpen: BAD } })], ['day.attempts', (h) => ({ ...h, day: { ...h.day, attempts: BAD } })],
  ['runs[0].player', (h) => ({ ...h, runs: [{ player: BAD, attempt: 0, joinTick: 0 }] })]])
  test(`one seat whose ${name} is no text or number does not stop every player's entry`, () => {
    let got, threw = null; try { got = ask(bad); } catch (e) { threw = e.message; }
    assert.equal(threw, null, `dayEntryOf throws for every player although six honest seats agree: ${threw}`);
    assert.equal(got.ok, true);
  });
