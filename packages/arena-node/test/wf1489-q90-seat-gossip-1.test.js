// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-seat-gossip-1: ONE GUARDIAN SEAT'S REFUNDED RECORD FOR A PAYOUT THE GATEWAY PAID.
// federationSays believes a REFUNDED record when the plan's inputs are spent, the refund txid is the plan's own dry run and the
// contract (output 0) is no longer held. But a contract the gateway CLAIMED (the invoice paid) is not held either: "output 0 gone" is
// PAID as much as REFUNDED. One guardian seat of the federation signs REFUNDED for the real, paid payout (every field public or a dry run
// of the stock client) and hands it to the seats before the coordinator's PAID reaches them. They move SENT -> REFUNDED (terminal), refuse
// the real PAID, and book a reserve row at the refund's output 0 - a refund transaction that never happened.
// Safe: a REFUNDED record whose refund output the federation never held is not kept; the seat reaches PAID and books no phantom row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as rp from '../src/reserve-payout.js';
import { largestPayoutMsat } from '../../arena-protocol/src/lock-settlement.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { world, SECRET_OF, NODE_KEYS, FED, PROPOSAL } from './reserve-payout-fixture.js';

const { PAYOUT, planIdOf, recordDigestOf, nonceOf, attemptOf } = rp;
const signedBy = (sk, rec) => { const r = { ...rec, from: toHex(schnorr.getPublicKey(sk)) }; return { ...r, sig: toHex(schnorr.sign(recordDigestOf(r), sk)) }; };

test('q90-seat-gossip-1: one guardian\'s REFUNDED for a paid payout is not kept, and no refund row is booked', async () => {
  const w = world();
  await w.seats[0].api.round({ height: 500 });
  const r0 = w.seats[0].api.stateOf(PROPOSAL);
  assert.equal(r0.state, PAYOUT.PAID, `the coordinator paid: ${r0.why}`);
  assert.equal(w.fed.payments.length, 1, 'the gateway paid once');
  const VICTIM = 6;
  const inbox = w.seats[VICTIM].inbox.splice(0);
  const paid = inbox.filter((r) => r.state === PAYOUT.PAID);
  // the records before PAID land first (PLANNED, SENT), as broadcast
  for (const r of inbox.filter((x) => x.state !== PAYOUT.PAID)) await w.seats[VICTIM].api.learn(r);
  const before = w.seats[VICTIM].api.stateOf(PROPOSAL);
  // THE ATTACK: seat 3 (a guardian seat of the federation) signs REFUNDED over the real plan; its refund txid is the stock client's dry run
  const plan = r0.plan;
  const fees = await w.port.fees();
  const dry = await w.port.settle({ claimPk: fromHex(plan.reserveKey), claims: [],
    refunds: [{ outpoint: { txid: fromHex(r0.txid), outIdx: 0n }, amountMsat: BigInt(plan.contractMsat) }],
    payouts: [{ payoutPk: fromHex(plan.reserveKey), msat: largestPayoutMsat(fees, BigInt(plan.contractMsat)) }], nonce: nonceOf(plan.proposal, attemptOf(plan), 'refund') });
  const refundTxid = String(dry.message);
  const forged = signedBy(SECRET_OF.get(NODE_KEYS[3]), { proposal: PROPOSAL, planId: planIdOf(plan), federation: FED, state: PAYOUT.REFUNDED, plan,
    txid: r0.txid, refundTxid });
  const got = await w.seats[VICTIM].api.learn(forged);
  // the coordinator's PAID arrives after
  const late = [];
  for (const r of paid) late.push(await w.seats[VICTIM].api.learn(r));
  const after = w.seats[VICTIM].api.stateOf(PROPOSAL);
  const refundRow = `${refundTxid}:0`;
  const phantom = w.state.kept.filter((k) => k.seat === VICTIM && k.row.outpoint === refundRow);
  const fedHolds = !!(await w.port.status({ txid: fromHex(refundTxid), outIdx: 0n })).stored;
  console.log(`FACTS q90-1: ${JSON.stringify({ before: before && before.state, forged: got, paidAfter: late, after: after && after.state,
    phantomRefundRows: phantom.map((k) => k.row), federationHoldsRefundOutput: fedHolds, payments: w.fed.payments.length })}`);
  assert.equal(fedHolds, false, 'the federation never held a refund output: the gateway paid');
  assert.equal(phantom.length, 0, `a reserve row at the refund output ${refundRow.slice(0, 16)}... the federation never held was booked`);
  assert.equal(after.state, PAYOUT.PAID, `the seat holds the paid payout as ${after.state} for good`);
});
