// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4479 (RULED 2026-12-07 Q1): a federation robbed by 2f + 1 never signs its own halt and its sessions go on, so the arbitration set refused every
// claim of a proven theft ("no seat lists a signed HALTED record") and the guardian bonds insured nothing. Now liquidationFromSeats settles it as
// liquidated-by-theft when a strict majority of the seats list the theft mark (the trigger) AND the arbiter's own re-check of the TheftProof stands
// (`verifyTheft`: sessionsShowMark with theft-verify, spendStands on its own chain 6 deep); the clocks count from the mark height, the theft spend's
// block. A mark the arbiter cannot re-check is not settled, however many seats list it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { liquidationFromSeats } from '../src/arbiter.js';

const FID = '39'.repeat(32), SPEND = 'ee'.repeat(32);
const mark = { federation: FID, kind: 'unbacked-spend', height: 352, txid: SPEND, state: 'CONFIRMED' };
const listing = (extra = {}) => ({ federation: FID, haltRecord: null, record: null, haltProof: null, alarm: mark, spentSet: null, ...extra });
const settle = (rows, verifyTheft, n = rows.length) => liquidationFromSeats(FID, rows, { seatCount: n, clocks: REGTEST_CLOCKS, verifyHalt: async () => ({ ok: false, why: 'none' }),
  ...(verifyTheft ? { verifyTheft } : {}) });

test('#4479 a theft mark a strict majority of the seats list is settled on the arbiter\'s own re-check; its clocks count from the mark height', async () => {
  const asked = [];
  const ok = await settle(Array.from({ length: 7 }, () => listing()), async (fid, m) => { asked.push([fid, m.kind, m.txid]); return { ok: true, markHeight: 352 }; });
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(asked, [[FID, 'unbacked-spend', SPEND]], 'the arbiter re-checks the mark the seats list');
  assert.equal(ok.haltHeight, 352, 'the liquidation counts from the theft spend\'s block');
  assert.equal(ok.haltBy, 'theft');
  assert.deepEqual([ok.liquidatesAt > 352, ok.claimWindowCloses > ok.liquidatesAt], [true, true]);
});

test('#4479 not settled: a mark the arbiter cannot re-check, a minority of the seats, seats naming other spends', async () => {
  const rows = Array.from({ length: 7 }, () => listing());
  const unchecked = await settle(rows, async () => ({ ok: false, why: 'the spend is 3 deep, 6 needed' }));
  assert.equal(unchecked.ok, false);
  assert.match(unchecked.why, /3 deep/);
  const noChecker = await settle(rows, null);
  assert.equal(noChecker.ok, false, 'an arbiter that checks no theft proof settles no theft');
  const minority = await settle([...Array.from({ length: 3 }, () => listing()), ...Array.from({ length: 4 }, () => listing({ alarm: null }))], async () => ({ ok: true, markHeight: 352 }));
  assert.equal(minority.ok, false, '3 of 7 seats list the mark');
  const split = await settle([...Array.from({ length: 4 }, () => listing()), ...Array.from({ length: 3 }, () => listing({ alarm: { ...mark, txid: 'dd'.repeat(32) } }))], async () => ({ ok: true, markHeight: 352 }), 9);
  assert.equal(split.ok, false, '4 of 9 seats name that spend');
  const raised = await settle(rows.map(() => listing({ alarm: { ...mark, state: 'RAISED' } })), async () => ({ ok: true, markHeight: 352 }));
  assert.equal(raised.ok, false, 'a mark no seat has confirmed is not a trigger');
});

// KANBAN #4482 part 1 (RULED #4479 Q3): the claims window of a federation robbed while it still runs is open from the mark while it reissues, and for the
// normal window after it stops reissuing (or halts) - whichever ends later; the remainder never goes to the reserves while a player may still claim.
import { liquidationSchedule } from '../../arena-protocol/src/federation-slash.js';
import { createLiquidationClaims } from '../src/liquidation-claims.js';
const theftLiq = (opts = {}) => liquidationFromSeats(FID, Array.from({ length: 7 }, () => listing()), { seatCount: 7, clocks: REGTEST_CLOCKS, verifyHalt: async () => ({ ok: false, why: 'none' }),
  verifyTheft: async () => ({ ok: true, markHeight: 352 }), ...opts });
test('#4482 a robbed federation that still reissues: the window stays open from the mark; once it stops, the normal window from then, whichever ends later', async () => {
  const mark = liquidationSchedule({ haltHeight: 352, clocks: REGTEST_CLOCKS });
  const open = await theftLiq();
  assert.equal(open.ok, true, open.why);
  assert.equal(open.liquidatesAt, mark.claimWindowOpens, 'claims open from the mark');
  assert.equal(open.windowOpen, true);
  assert.ok(open.claimWindowCloses > 1e12 && open.lateClaimsUntil > 1e12 && open.remainderSplitsAt > 1e12, `open while it reissues: ${open.claimWindowCloses}`);
  const stopped = await theftLiq({ reissueStoppedAt: 900 });
  assert.equal(stopped.windowOpen, false);
  assert.deepEqual([stopped.liquidatesAt, stopped.claimWindowCloses, stopped.remainderSplitsAt], [mark.claimWindowOpens, liquidationSchedule({ haltHeight: 900, clocks: REGTEST_CLOCKS }).claimWindowCloses, liquidationSchedule({ haltHeight: 900, clocks: REGTEST_CLOCKS }).remainderSplitsAt], 'the normal window after it stopped');
  const early = await theftLiq({ reissueStoppedAt: 300 });
  assert.equal(early.claimWindowCloses, mark.claimWindowCloses, 'it stopped reissuing before the mark: the window from the mark ends later');
});
test('#4482 the plan splits no remainder to the reserves while the window is open, and does once the normal window after the stop has passed', async () => {
  let liq = await theftLiq(), tip = 5000;
  const c = createLiquidationClaims({ validate: async () => ({ ok: false }), liquidationOf: async () => liq, height: async () => tip, escrowMsatOf: async () => 5_000_000n, clocks: REGTEST_CLOCKS });
  const p1 = await c.plan(FID);
  assert.equal(p1.ok, true, p1.why);
  assert.equal(p1.split, null, 'far past the mark\'s own window, but the federation still reissues: nothing to the reserves');
  liq = { ...(await theftLiq({ reissueStoppedAt: 900 })), theftCapMsat: '1000000', escrowsAvailableMsat: '5000000' };   // #4482 part 2: the cap read
  const p2 = await c.plan(FID);
  assert.ok(p2.split, `after the window from the stop: ${JSON.stringify(p2).slice(0, 200)}`);
});
