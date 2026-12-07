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
