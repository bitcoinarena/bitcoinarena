// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r80 client-2: reservesPaymentsOut counts a passed vote once per LISTED proposal, not once per node: a node's payout records
// are counted once each (`mine`), its proposals are not. One node whose GET /funding lists a made-up proposal five times with
// vote { state: 'passed' } gives that vote the five nodes `needed`: the reserves page shows a passed, bond-weighted vote that no other node
// holds, as pending payment out - and a payout record five honest nodes list for an unpassed proposal reads as backed by that vote.
// SAFE: a node is one vote for a proposal's result, however often its answer lists it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reservesPaymentsOut } from '../src/reserves-page.js';

test('one node listing a proposal five times is not five nodes holding its vote passed (r80 client-2)', () => {
  const FAKE = 'ee'.repeat(32);
  const forged = { id: FAKE, purpose: 'pay the liar', lnurl: 'liar@evil.example', amountSats: '5000000', vote: { state: 'passed', count: { turnoutPct: 90, approvalPct: 99 } } };
  const honest = { payouts: [], proposals: [] };
  const liar = { payouts: [], proposals: Array.from({ length: 5 }, () => ({ ...forged })) };
  const got = reservesPaymentsOut({ answers: [liar, honest, honest, honest, honest, honest, honest], needed: 5 });
  console.log(`  pending: ${JSON.stringify(got.pending.map((p) => [p.proposal.slice(0, 8), p.amountSats, p.vote && p.vote.agreeing]))}`);
  assert.ok(!got.pending.some((p) => p.proposal === FAKE),
    `one node of seven made proposal ${FAKE.slice(0, 8)} (${forged.amountSats} sat to ${forged.lnurl}) read as a vote passed on 5 nodes, pending payment out`);
});
