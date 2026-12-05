// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4427 (live 2026-12-05 00:32-03:40Z, 1.9 b0cf64ed7 rolled seat by seat onto 27e081d91): NO CLAIM KEY FORMED. The attempt clock D of
// a committee epoch is written once at each seat's first run and is never compared between seats. #4411 moved a market round's seating close
// from start - 120 s to its window's start - 120 s: a seat on the new code and a seat on the old code named two D 900 s apart for the same
// committee. Measured on the 14 testnet4 seats (dkg_attempts 'clock' rows): 20 epochs from 00:33Z held two clocks exactly 900 s apart, 19
// never formed a key - e.g. 69e60e4b: b3 and m1 at the early D abandoned attempts 0..30, b2 b5 b7 m3 signed b5's attempt 0 fifteen minutes
// later (4 of 5), no key. A seat on 27e081d91 names D = start - 120 s + 30 s for every market round.
// SAFE: until MARKET_KEY_WINDOW_FROM_MS (one day after the whole roll, the same at every seat) the new code names the old code's D.
process.env.ARENA_MARKET_KEY_WINDOW_FROM_MS = String(8.64e15);   // the roll window: the window day not reached yet
import test from 'node:test';
import assert from 'node:assert/strict';
import { lockRound } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { UPDOWN, UPDOWN_TERMS, UPDOWN_PERIOD_MS } from './plugins/updown/index.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { SEATING_LEAD_MS } from '../../arena-protocol/src/seating.js';
import { DKG_DEADLINE_AFTER_SEATING_MS } from '../src/dkg-attempts.js';

const P = Number(UPDOWN_PERIOD_MS);
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0),
  donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };

test('#4427: during a roll a market committee\'s claim-key clock is the one a seat on the old code names (start - 120 s + 30 s)', async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, alignCloseMs: P, stakeExpiryFor: (c) => marketExpiryBlocks(c, UPDOWN_TERMS).blocks,
    endMs: testNow() + 1800000, serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    const windowStart = Number(w.c.entryCloseMs) - P;
    assert.ok(windowStart < Number(w.c.startTimeMs), 'the fixture\'s market round opens its window before its start time');
    // what a seat on 27e081d91 (before #4411) writes as this committee's clock
    const oldSeat = Number(w.c.startTimeMs) - Number(SEATING_LEAD_MS) + DKG_DEADLINE_AFTER_SEATING_MS;
    const D = w.nodes.map((d) => d.dkg.deadlineAt(w.c.nodes));
    console.log('  FACTS (#4427):', JSON.stringify({ windowStart, startTimeMs: Number(w.c.startTimeMs), oldSeat, D, apartS: D.map((x) => (oldSeat - x) / 1000) }));
    for (const got of D) assert.equal(got, oldSeat, `this seat's clock is ${(oldSeat - got) / 1000} s before the clock a seat on the old code `
      + 'names for the same committee: the early seats abandon every attempt before the late ones begin, and the key never forms');
  } finally { await w.close(); }
});
