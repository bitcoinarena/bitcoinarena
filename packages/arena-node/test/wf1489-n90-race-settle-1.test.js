// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 n90-race-settle #1: A RESERVE PAYOUT'S ATTEMPT EXPIRES AT THE CO-SIGNERS WHILE ITS SIGNED TRANSACTION IS STILL OUT THERE.
// One guardian seat (seat 0, the turn's coordinator at the decision height) plans attempt 0 from the SECOND reserve output (planStands accepts
// any inputs that cover X), gathers the threshold signature over it and does not hand it in. The co-signers expire attempt 0 after
// PLAN_EXPIRY_BLOCKS (its inputs are unspent at the federation) and free its inputs; the next turn's honest guardian plans attempt 1 from
// the FIRST reserve output, and it pays. The withheld attempt-0 transaction still spends an unspent output, so seat 0 hands it in later and
// the federation takes it: one proposal, two contracts funded from the reserve.
// SAFE BEHAVIOUR: one proposal moves reserve money at most once - the next attempt spends the expired attempt's inputs (or the expiry is
// otherwise bound to the signed transaction), so the withheld signature can no longer land beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rp from '../src/reserve-payout.js';
import { world, PROPOSAL } from './reserve-payout-fixture.js';

const { PAYOUT } = rp;
const pass = async (w, heights) => { for (const h of heights) for (const s of w.seats) { try { await s.api.round({ height: h }); } catch { /* next */ } } await w.deliver(); };
const heights = (from, to) => Array.from({ length: (to - from) / 2 + 1 }, (_, k) => from + 2 * k);
const states = (w) => w.seats.map((s) => (s.api.stateOf(PROPOSAL) || {}).state || '-').join(',');

test('n90-1 a withheld signed attempt lands after the co-signers expired it and paid the next attempt: the reserve pays one proposal twice', async () => {
  const sess = { n: 40 };
  let w;
  // seat 0 (the attacker's modified seat) reads the second reserve output as its oldest: its own pick (a modified seat picks any inputs) is the second output
  w = world({ rows: [80000000n, 80000000n], amountSats: 70000n,
    more: (i) => ({ sessionsOf: () => ({ session: sess.n }), ...(i === 0 ? { reserveRows: () => w.reserveRows.map((r, k) => ({ ...r, verifiedMs: k === 1 ? 0 : r.verifiedMs })) } : {}) }) });
  const { settle } = w.port;
  const withheld = [];
  // seat 0 keeps its signed attempt 0 instead of handing it in (from the co-signers' side: no transaction ever appears)
  w.port.settle = async (a) => {
    if (a.signature && Buffer.from(a.nonce).toString('hex') === Buffer.from(rp.nonceOf(PROPOSAL, 0)).toString('hex')) { if (!withheld.length) withheld.push(a); return { accepted: false, error: 'not handed in' }; }
    return settle(a);
  };
  await pass(w, [500]);
  assert.equal(withheld.length, 1, `seat 0 gathered a threshold signature over attempt 0 (${states(w)})`);
  assert.equal(withheld[0].refunds.length, 1);
  const attempt0Input = `${Buffer.from(withheld[0].refunds[0].outpoint.txid).toString('hex')}:${withheld[0].refunds[0].outpoint.outIdx}`;
  for (const h of heights(502, 600)) { sess.n += 1; await pass(w, [h]); }
  console.log(`  n90-1 after the honest passes: ${states(w)}; ${w.fed.submits.length} transaction(s), ${w.fed.payments.length} payment(s); attempt 0 spends ${attempt0Input.slice(0, 8)}`);
  { const pl = w.seats[3].api.stateOf(PROPOSAL).plan; console.log(`  n90-1 paid plan: attempt ${pl.attempt || 0}, inputs ${pl.refunds.map((x) => x.outpoint.slice(0, 8)).join(',')}`); }
  // seat 0 now hands in the attempt-0 transaction it kept
  const late = await settle(withheld[0]);
  console.log(`  n90-1 the withheld attempt 0 handed in late: accepted=${late.accepted} ${late.error || ''}; ${w.fed.submits.length} transaction(s) for one proposal`);
  assert.equal(w.fed.submits.length, 1, `the reserve funded ${w.fed.submits.length} payout contracts for one proposal (the expired attempt's signed transaction landed beside the next attempt)`);
});
