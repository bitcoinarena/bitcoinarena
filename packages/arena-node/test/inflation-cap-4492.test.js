// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN INFLATION THEFT'S CAP IS READ, AT THE SESSION BEFORE THE INFLATION (kanban #4492, RULED 2026-12-09 comment 13863; the audit's wf1489-sm1-census-13):
// the mark carried the seat's chain TIP at its audit pass, the cap asked for the first session at or after it among sessions 0..mark.session - none
// reaches a tip - and "the cap waits" held every claim forever. Now the mark's height is the inflation session's consensus height (as the verified
// sessions say it), the cap is the outstanding e-cash at the end of the session BEFORE it (the thief's notes of the inflation session left out), an
// inflation in session 0 has a cap of 0, said so, and a cap session the range does not hold is a named reason with the escrow held, not a wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflationCapMsat } from '../src/theft-cap.js';
import { liquidationFromSeats } from '../src/arbiter.js';
import { createLiquidationClaims } from '../src/liquidation-claims.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';

const FID = '4a'.repeat(32);
const COVERS = [990, 994, 998, 1000, 1004];                 // consensus heights of sessions 0..4; the tip is 1006
const ISSUED = [1_000_000n, 2_000_000n, 3_000_000n, 3_000_000n, 3_000_000n];
const REDEEMED = [0n, 500_000n, 1_000_000n, 4_000_000n, 4_000_000n];   // the inflation is in session 3
const verify = async ({ sessions: s }) => { const k = s.length - 1;
  return { federationMatches: true, verified: s.length, sessions: s.length, coversHeight: COVERS[k], cumulativeIssuedMsat: String(ISSUED[k]), cumulativeRedeemedMsat: String(REDEEMED[k]) }; };
const sessions = (n) => Array.from({ length: n }, (_, i) => `s${i}`);

async function planWith({ markHeight, capMsat, capWhy = null }) {
  const listing = { federation: FID, haltRecord: null, record: null, haltProof: null, spentSet: null, alarm: { federation: FID, kind: 'inflation', session: 3, height: markHeight, state: 'CONFIRMED' } };
  const liqOf = async () => ({ ...(await liquidationFromSeats(FID, Array.from({ length: 7 }, () => listing), { seatCount: 7, clocks: REGTEST_CLOCKS,
    verifyHalt: async () => ({ ok: false, why: 'none' }), verifyTheft: async () => ({ ok: true, markHeight, capMsat, capWhy }), reissueStoppedAt: markHeight + 20 })), escrowsAvailableMsat: '50000000' });
  let tip = markHeight + 20;
  const claims = createLiquidationClaims({ validate: async () => ({ ok: true, notes: [{ nonce: 'ab'.repeat(32), amountMsat: '700000' }] }), liquidationOf: liqOf,
    height: async () => tip, escrowMsatOf: async () => 50_000_000n, clocks: REGTEST_CLOCKS, take: async () => ({ ok: true }) });
  const got = await claims.offer({ federation: FID, payoutPk: '02' + '11'.repeat(32), ecash: 'notes' });
  assert.equal(got.ok, true, JSON.stringify(got));
  tip = markHeight + 1000;
  return claims.plan(FID);
}

test('#4492 the inflation mark is at its session\'s consensus height, the cap at the session before, and the claims are paid', async () => {
  // the mark height: the verified sessions 0..3 (the proof's range) end at consensus height 1000 - not the tip 1006
  const mark = (await verify({ sessions: sessions(4) })).coversHeight;
  assert.equal(mark, 1000);
  const cap = await inflationCapMsat({ federationId: FID, config: 'cc', sessions: sessions(4), inflationSession: 3, verify });
  assert.equal(cap.ok, true, cap.why);
  assert.deepEqual([cap.session, cap.capMsat], [2, 2_000_000n], 'outstanding at the end of session 2: 3,000,000 issued - 1,000,000 redeemed; session 3\'s notes left out');
  const plan = await planWith({ markHeight: mark, capMsat: String(cap.capMsat) });
  assert.equal(plan.ok, true, plan.why);
  assert.equal(plan.theftPay.held, false, JSON.stringify(plan.theftPay));
  assert.equal(plan.theftPay.payableMsat, '2000000');
  assert.equal(plan.paidNotes.length, 1, 'the claim is paid at the window\'s end');
});

test('#4492 an inflation in session 0 has a cap of 0, said so; a cap session the range lacks is a named reason, the escrow held', async () => {
  const zero = await inflationCapMsat({ federationId: FID, config: 'cc', sessions: sessions(1), inflationSession: 0, verify });
  assert.equal(zero.ok, true);
  assert.equal(zero.capMsat, 0n);
  assert.match(zero.why, /session 0: no session before it, the cap is 0/);
  const lacking = await inflationCapMsat({ federationId: FID, config: 'cc', sessions: sessions(2), inflationSession: 3, verify });
  assert.deepEqual([lacking.ok, lacking.terminal, lacking.why], [false, true, 'cap session 2 not available']);
  const plan = await planWith({ markHeight: 1000, capMsat: null, capWhy: lacking.why });
  assert.equal(plan.theftPay.held, true);
  assert.match(plan.theftPay.why, /cap session 2 not available; the escrow is held/);
  assert.equal(plan.split, null, 'nothing goes to the reserves while the cap is unread');
});

test('#4492 the arbiter names an escrow held for an unread cap on its status door (point 4)', async () => {
  const { serveArbiter } = await import('../src/arbiter.js');
  const held = [{ federation: FID, why: 'cap session 2 not available', escrowMsat: '50000000' }];
  const doors = await serveArbiter({ set: { network: 'regtest', k: 5, members: [] }, allow: () => ({ ok: false }), theftHeld: () => held });
  try {
    const st = await (await fetch(`http://127.0.0.1:${doors.port}/status`)).json();
    assert.deepEqual(st.theftHeld, held);
  } finally { await doors.close(); }
});
