// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4411 (measured live 2026-12-04 22:30-22:45Z, round faca5992, btc-updown-15m): A MARKET'S CLAIM KEY WAS DUE 90 s BEFORE ITS CLOSE.
// The claim key's DKG deadline D is the round's seating close + 30 s (kanban #4056), and a market is seated 120 s before its WINDOW opens
// (seating.js seatingCloseMs). server.js claimKeyTiming read `marketWindowFor(contract).window` - but marketWindowFor already answers the
// window - so the window was always null and a market's seating close was its start time (= its entry close) - 120 s. Live, a fresh
// committee's key formed at 22:43:30 for a window 22:30-22:45: every order before then was refused "no claim key yet".
// SAFE: a market round's claim-key deadline is its window's start - 120 s + 30 s.
// kanban #4427: the window counts from MARKET_KEY_WINDOW_FROM_MS (one day for every seat); this test reads the clock after that day
process.env.ARENA_MARKET_KEY_WINDOW_FROM_MS = '0';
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

test('#4411: a market round\'s claim-key deadline counts from its window\'s seating close, not from 120 s before its entry close', async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, alignCloseMs: P, stakeExpiryFor: (c) => marketExpiryBlocks(c, UPDOWN_TERMS).blocks,
    endMs: testNow() + 1800000, serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    const windowStart = Number(w.c.entryCloseMs) - P;
    assert.ok(windowStart < Number(w.c.startTimeMs), 'the fixture\'s market round opens its window before its start time');
    const want = windowStart - Number(SEATING_LEAD_MS) + DKG_DEADLINE_AFTER_SEATING_MS;
    const D = w.nodes.map((d) => d.dkg.deadlineAt(w.c.nodes));
    console.log('  FACTS (#4411):', JSON.stringify({ windowStart, startTimeMs: Number(w.c.startTimeMs), entryCloseMs: Number(w.c.entryCloseMs), want, D }));
    for (const got of D) assert.equal(got, want, `the claim key's deadline is ${(Number(w.c.entryCloseMs) - got) / 1000} s before the market closes, `
      + `not ${(Number(w.c.entryCloseMs) - want) / 1000} s: its orders wait for a key the whole window`);
  } finally { await w.close(); }
});
