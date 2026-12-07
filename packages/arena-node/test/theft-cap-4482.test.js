// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4482 part 2 (RULED 2026-12-07, comment 13728): a robbed federation's insured total is CAPPED at its outstanding e-cash (issued minus redeemed) by the
// end of the first signed session whose consensus height is at or after the mark - read from its own signed sessions, the same at every arbiter. Claims are
// collected for the whole window and nothing is paid before it closes; then payable = min(cap, the guardian-bond escrows available): at or below it every
// claim in full, above it every claim pro rata (rounded down to the msat), the rest to the reserves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { createLiquidationClaims } from '../src/liquidation-claims.js';
import * as cap from '../src/theft-cap.js';

const FID = '39'.repeat(32), PK = (n) => `02${String(n).padStart(2, '0').repeat(32)}`;
// sessions 0..5: consensus heights 340, 345, 350, 355, 360, 365; issued/redeemed running totals per session
const HEIGHTS = [340, 345, 350, 355, 360, 365], ISSUED = [0, 200, 500, 600, 900, 1000].map((x) => BigInt(x) * 1000n), REDEEMED = [0, 0, 100, 100, 100, 300].map((x) => BigInt(x) * 1000n);
const verify = (calls) => async (input) => { const k = input.sessions.length - 1; calls.push(k);
  return { mode: 'theft-verify', federationMatches: true, verified: k + 1, sessions: k + 1, firstSession: 0, lastSession: k, coversHeight: HEIGHTS[k], cumulativeIssuedMsat: String(ISSUED[k]), cumulativeRedeemedMsat: String(REDEEMED[k]) }; };

test('#4482 the cap is the outstanding e-cash at the end of the first signed session at or after the mark, read the same way by every arbiter', async () => {
  const calls = [];
  const sessions = HEIGHTS.map((_, i) => `0${i}`);
  const a = await cap.theftCapMsat({ federationId: FID, config: 'c0', sessions, markHeight: 352, verify: verify(calls) });
  assert.deepEqual([a.ok, a.session, a.capMsat], [true, 3, 500000n], 'session 3 (height 355) is the first at or after 352: issued 600 000 - redeemed 100 000');
  const b = await cap.theftCapMsat({ federationId: FID, config: 'c0', sessions, markHeight: 352, verify: verify([]) });
  assert.equal(b.capMsat, a.capMsat, 'the same at every arbiter');
  const short = await cap.theftCapMsat({ federationId: FID, config: 'c0', sessions, markHeight: 400, verify: verify([]) });
  assert.equal(short.ok, false, 'no session reaches the mark yet');
});

const liqOf = (over = {}) => ({ ok: true, federation: FID, haltHeight: 352, haltBy: 'theft', liquidatesAt: 362, claimWindowCloses: 442, lateClaimsUntil: 442, remainderSplitsAt: 443,
  closeFrom: 352, windowOpen: false, spentNonces: [], theftCapMsat: '1000000', escrowsAvailableMsat: '50000000', ...over });
const world = (amounts, liq, tip) => createLiquidationClaims({ validate: async () => ({ ok: false }), liquidationOf: async () => liq, height: async () => tip, escrowMsatOf: async () => 0n, clocks: REGTEST_CLOCKS,
  load: () => amounts.map((m, i) => ({ federation: FID, nonce: `${String(i).padStart(2, '0')}`.repeat(33), amountMsat: String(m), height: 370, payoutPk: PK(i + 1), haltHeight: 352 })) });
const total = (p) => p.accepted.reduce((a, c) => a + BigInt(c.amountMsat), 0n);

test('#4482 nothing is paid before the window closes', async () => {
  const p = await world([300000, 200000], liqOf(), 400).plan(FID);
  assert.equal(p.ok, true, p.why);
  assert.deepEqual(p.accepted, [], 'the ledger names no claim to pay while claims are still collected');
  const open = await world([300000, 200000], liqOf({ windowOpen: true, claimWindowCloses: Number.MAX_SAFE_INTEGER }), 5000).plan(FID);
  assert.deepEqual(open.accepted, [], 'nor while the robbed federation still reissues');
});
test('#4482 at the window\'s end: below the cap in full; at twice the cap half each; an escrow smaller than the cap limits what is payable', async () => {
  const full = await world([300000, 200000], liqOf(), 450).plan(FID);
  assert.deepEqual(full.accepted.map((c) => c.amountMsat), ['300000', '200000'], 'claims 500 000 under the cap 1 000 000: in full');
  const half = await world([1200000, 800000], liqOf(), 450).plan(FID);
  assert.deepEqual(half.accepted.map((c) => c.amountMsat), ['600000', '400000'], 'claims 2 000 000, twice the cap: half each');
  const thin = await world([1200000, 800000], liqOf({ escrowsAvailableMsat: '500000' }), 450).plan(FID);
  assert.equal(total(thin), 500000n, 'the escrows hold 500 000: that is payable, pro rata');
  assert.deepEqual(thin.accepted.map((c) => c.amountMsat), ['300000', '200000']);
  const odd = await world([1, 1, 1], liqOf({ theftCapMsat: '2' }), 450).plan(FID);
  assert.ok(total(odd) <= 2n, 'rounded down to the msat');
  const noCap = await world([300000], liqOf({ theftCapMsat: null }), 450).plan(FID);
  assert.deepEqual(noCap.accepted, [], 'no cap read yet: nothing paid');
});
