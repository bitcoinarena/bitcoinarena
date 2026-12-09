// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4487 - wf1489 sm1 settle-2 (state audit, find-only): the arbiter freezes the halt height at its first good pass (#2617 `frozen`), and since #4479 the
// EARLIEST of record / halt proof / theft mark counts. A federation liquidated from its halt record at H, whose theft mark (the theft spend's block,
// before H) is confirmed by the seats only later (6 deep + session export), now picks the mark: liquidationFromSeats refuses for good ("this arbiter
// counts from H since its first pass"). Every later plan / payOutLiquidation pass is refused: the escrow (already pegged into the safe federation),
// the accepted claims and the remainder are stuck forever.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { liquidationFromSeats } from '../src/arbiter.js';

const FID = '39'.repeat(32), SPEND = 'ee'.repeat(32), REC = 'cd'.repeat(40);
const mark = { federation: FID, kind: 'unbacked-spend', height: 352, txid: SPEND, state: 'CONFIRMED' };
const listing = (extra = {}) => ({ federation: FID, haltRecord: REC, record: REC, haltProof: null, alarm: null, spentSet: null, ...extra });
const opts = (frozen) => ({ seatCount: 7, clocks: REGTEST_CLOCKS, frozen,
  verifyHalt: async () => ({ ok: true, record: { height: 400 }, signers: [0, 1, 2] }), verifyTheft: async () => ({ ok: true, markHeight: 352 }) });

test('wf1489 sm1 settle-2: a theft mark confirmed after the record-halt liquidation started does not leave the liquidation unsettleable for good', async () => {
  const first = await liquidationFromSeats(FID, Array.from({ length: 7 }, () => listing()), opts(null));
  assert.equal(first.ok, true, first.why);
  assert.equal(first.haltHeight, 400);
  const frozen = { height: first.haltHeight };            // tools/arbiter.mjs state.liquidationHalts[fid], kept at the first good pass
  const later = await liquidationFromSeats(FID, Array.from({ length: 7 }, () => listing({ alarm: mark })), opts(frozen));
  console.log('  MEASURED settle-2:', JSON.stringify({ first: first.haltHeight, later: later.ok ? later.haltHeight : later.why }));
  assert.equal(later.ok, true, `the liquidation under way is refused from now on: ${later.why}`);
});
