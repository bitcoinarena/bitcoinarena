// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TESTNET4 LATE DAY AT A SEAT (kanban #4911, spec comment 14849): a seat hosting Orange Pill Run opens a late day round (13:00Z to 24:00Z), takes
// it as the day's round with the level of the day before the day it runs in - the 00:00 round's (d1d716af's) - and refuses a second late round
// of the game the same day; the next day's round opens as before. Not on regtest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { levelDayOfRound } from '../../arena-protocol/src/day-round.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const H = 3600000n, DAY = 1797206400000n;   // 2026-12-14 00:00:00 UTC
const late = (startH, over = {}) => dayContract({ startMs: DAY + BigInt(startH) * H, dayMs: (24n - BigInt(startH)) * H, networkId: NETWORK_ID_TESTNET4, protocolVersion: 41, ...over });
const why = (f) => { try { f(); return 'taken'; } catch (e) { return e.message; } };

test('#4911 a seat opens a testnet4 late day round as the day\'s round, its level the 00:00 round\'s; a second late round of the game that day is refused', () => {
  const r = new Round(openStore(), () => Number(DAY + 11n * H), { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  const full = dayContract({ startMs: DAY, networkId: NETWORK_ID_TESTNET4, protocolVersion: 41 });   // the day's 00:00 round (d1d716af's shape)
  r.open(full);
  const c = late(13);
  const id = r.open(c);
  const d = r.dayOf(c);
  assert.ok(d && d.late, 'a late day round');
  assert.equal(roundEndMs(c), DAY + 24n * H, 'it ends at 24:00Z');
  assert.equal(levelDayOfRound(d), levelDayOfRound(r.dayOf(full)), 'the level of the day before the day it runs in: 12-13, as the 00:00 round\'s');
  assert.equal(levelDayOfRound(d), Number(DAY / 1000n) - 86400);
  assert.deepEqual(r.open(c), id, 'the same round opened again is the same round');
  assert.match(why(() => r.open(late(14))), /one a game a day/, 'a second late round of the game that day');
  // the next day's rounds as before: its 00:00 round, and a late one of that day
  assert.equal(why(() => r.open(dayContract({ startMs: DAY + 24n * H, networkId: NETWORK_ID_TESTNET4, protocolVersion: 41 }))), 'taken', 'the 12-15 primary');
  assert.equal(why(() => r.open(late(13, { startMs: DAY + 37n * H }))), 'taken', 'a late round of the next day');
});

test('#4911 not on regtest: the same late round is no day round there, and refused', () => {
  const r = new Round(openStore(), () => Number(DAY + 11n * H), { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  assert.match(why(() => r.open(late(13, { networkId: NETWORK_ID_REGTEST }))), /86,400 s|00:00:00 UTC/);
});

test('#4912 a held late round above the version its game\'s client speaks is no late day of the game: one at the client\'s version is taken, then no other', () => {
  const m = { ...OPR_TEST_MANIFEST, maxProtocolVersion: 40 };   // Orange Pill Run v3: its pinned client speaks up to 40
  const r = new Round(openStore(), () => Number(DAY + 17n * H), { plugins: [oprRegistration(m)] });
  r.open(late(13, { protocolVersion: 41 }));   // 04a7a92e: written at 41
  assert.equal(why(() => r.open(late(19, { protocolVersion: 40 }))), 'taken', 'the replacement at 40');
  assert.match(why(() => r.open(late(20, { protocolVersion: 40 }))), /one a game a day/);
});
