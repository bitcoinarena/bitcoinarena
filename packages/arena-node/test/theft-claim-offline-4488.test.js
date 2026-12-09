// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4488 (wf1489 sm1 settle-1, state audit 2026-12-08): a claim on a federation liquidated BY THEFT (#4479) whose reissue into the arbitration set's client
// times out is taken without its notes. offer() refuses an offline take only when `liq.alarm` is set (#1253), but the arbiter's liquidationOf is
// liquidationFromSeats, which names a theft as haltBy 'theft' / `theft` and never sets `alarm`. The robbed federation still runs, so the holder
// redeems the same notes there and is paid again from the escrow at the window's end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { liquidationFromSeats } from '../src/arbiter.js';
import { createLiquidationClaims } from '../src/liquidation-claims.js';

const FID = '39'.repeat(32), SPEND = 'ee'.repeat(32), P1 = '02' + '11'.repeat(32), NONCE = 'ab'.repeat(32);
const mark = { federation: FID, kind: 'unbacked-spend', height: 352, txid: SPEND, state: 'CONFIRMED' };
const listing = () => ({ federation: FID, haltRecord: null, record: null, haltProof: null, alarm: mark, spentSet: null });

test('wf1489 sm1 settle-1: a theft liquidation\'s claim whose reissue times out is not taken without its notes', async () => {
  const liq = await liquidationFromSeats(FID, Array.from({ length: 7 }, listing), { seatCount: 7, clocks: REGTEST_CLOCKS,
    verifyHalt: async () => ({ ok: false, why: 'none' }), verifyTheft: async () => ({ ok: true, markHeight: 352 }) });
  assert.equal(liq.ok, true, liq.why);
  assert.equal(liq.haltBy, 'theft');
  const c = createLiquidationClaims({
    validate: async () => ({ ok: true, amountMsat: 50_000_000n, notes: [{ nonce: NONCE, amountMsat: 50_000_000n }] }),
    liquidationOf: async () => liq, height: async () => liq.liquidatesAt + 5, escrowMsatOf: async () => 100_000_000n, clocks: REGTEST_CLOCKS,
    // the arbiter's fedimint-cli reissue killed at its 120 s timeout: { offline: true }
    take: async () => ({ ok: false, offline: true, why: 'timed out' }),
  });
  const got = await c.offer({ federation: FID, ecash: 'e1', payoutPk: P1 });
  console.log('  MEASURED settle-1:', JSON.stringify({ status: got.status, accepted: (got.accepted || []).length, claimed: c.claimed(FID).length, alarm: liq.alarm ?? null }));
  assert.equal(c.claimed(FID).length, 0, 'the robbed federation still runs: notes not taken must not be claimed (the holder redeems them there too)');
  assert.equal(got.status, 503);
});
