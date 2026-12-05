// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4330 step 5, ruling #4424 (A): A GATEWAY THAT DOES NOT PAY GETS NO FEE. A payout's first seated gateway never pays: its contract
// (invoice + that gateway's fee) is refunded IN FULL at its expiration (+144 at most, #4417), and the re-send spends the whole refund
// through the second seated gateway. The recipient is paid the refund minus ONE gateway fee (the paying gateway's) and the federation's
// fee per attempt: one for the first contract, one for the re-send's input and output. No second gateway fee, no code change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort, TWO_GATEWAYS } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lnv2FeeMsat, largestPayoutMsat } from '../../arena-protocol/src/lock-settlement.js';
import { sendableInvoiceMsat } from '../../arena-protocol/src/winnings-send.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };
const START = 1000;
const FED = { ppm: 2000n, baseMsat: 0n };   // a federation fee that shows (§22A: base 0)

test('wf1489 4330 step 5 (#4424 A): first seated gateway never pays -> refunded in full at +144, re-sent through the second; one gateway fee, a federation fee per attempt', async () => {
  const port = lockPort({ height: START });
  // EVERY ATTEMPT 0 IS THROUGH A GATEWAY THAT NEVER PAYS (its contract ends at START + 144 at most); a re-send (planned later) is paid
  const send = port.send.bind(port);
  port.send = async (a) => (a && a.auth && (BigInt(a.expiration) <= BigInt(START + 144) || BigInt(a.expiration) <= BigInt(port.height))
    ? { ...(await send({ ...a, auth: null })), sent: false, why: `${a.gateway} did not pay` } : send(a));
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  try {
    await lockAndPlay(w, WALKER, { noMarks: true });
    port.feeRule = FED;
    await closeRound(w);
    const st = await untilSettled(w, 90000);
    assert.equal(st.state, 'ACCEPTED', st.why);
    const attempts = () => proposerOf(w).round.sendAttemptsOf(w.rid).filter((r) => r.donation);
    let first = [];
    for (const stop = Date.now() + 30000; Date.now() < stop; await wait(250)) {
      first = attempts().filter((r) => r.attempt === 0 && r.state === 'SENDING');
      if (first.length === TEST_DONATION_SET_REGTEST.recipients.length) break;
    }
    assert.equal(first.length, TEST_DONATION_SET_REGTEST.recipients.length, 'not every share has an unpaid attempt 0');
    assert.equal(port.gatewayPayments.length, 0, 'a gateway that never pays was counted as paying');
    // the first contract ends within 144 blocks of its plan (#4417), whatever the gateway's own default (1440)
    for (const r of first) assert.ok(BigInt(r.expiration) <= BigInt(START + 144), `attempt 0 expires at ${r.expiration}, past ${START} + 144`);

    // AT THE FIRST CONTRACTS' EXPIRY (+144, not +1440): refunded and re-sent
    port.height = Number(first.reduce((m, r) => (BigInt(r.expiration) > m ? BigInt(r.expiration) : m), 0n));
    let paid = [];
    for (const stop = Date.now() + 60000; Date.now() < stop; await wait(250)) {
      paid = attempts().filter((r) => r.state === 'PAID');
      if (paid.length === first.length) break;
    }
    const refunds = port.settlements.flatMap((x) => x.refunds || []);
    const facts = first.map((a0) => {
      const a1 = attempts().find((r) => toHex(r.entryId) === toHex(a0.entryId) && r.attempt === 1);
      return { a0: [a0.gatewayUrl, String(a0.payoutMsat), String(a0.invoiceMsat)], a1: a1 && [a1.gatewayUrl, a1.state, String(a1.payoutMsat), String(a1.invoiceMsat)] };
    });
    console.log('  MEASURED wf1489-4330-resend-one-gateway-fee:', JSON.stringify({ height: port.height, facts, refunds: refunds.map((r) => String(r.amountMsat)),
      payments: port.gatewayPayments.map((x) => [x.gateway, String(x.amountMsat)]) }));
    assert.equal(paid.length, first.length, 'not every share was paid by its re-send');
    assert.equal(port.gatewayPayments.length, first.length, 'a share was paid by more or fewer than one gateway');

    for (const a0 of first) {
      const a1 = attempts().find((r) => toHex(r.entryId) === toHex(a0.entryId) && r.attempt === 1);
      assert.ok(a1 && a1.state === 'PAID', 'the re-send did not pay');
      const gw1 = TWO_GATEWAYS.find((g) => g.url === a1.gatewayUrl);
      assert.ok(gw1 && a1.gatewayUrl !== a0.gatewayUrl, 'the re-send did not go through the second seated gateway');
      // REFUNDED IN FULL: the refund spent is attempt 0's whole contract, the failed gateway's fee part included
      const r = refunds.filter((x) => String(x.amountMsat) === String(a0.payoutMsat));
      assert.ok(r.length >= 1, `attempt 0's contract of ${a0.payoutMsat} msat was not refunded in full: ${refunds.map(String)}`);
      // the re-send's contract: the refund less the federation's fee for its input and its output, and nothing for the failed gateway
      const p0 = BigInt(a0.payoutMsat), p1 = BigInt(a1.payoutMsat), i1 = BigInt(a1.invoiceMsat);
      assert.equal(p1, largestPayoutMsat(FED, p0 - lnv2FeeMsat(FED, p0)), 'the re-send contract is not the refund less the federation fee');
      assert.equal(i1, sendableInvoiceMsat(p1, gw1.sendFeeDefault), 'the re-send invoice is not the contract less the paying gateway\'s fee');
      // ONE GATEWAY FEE: what the recipient lost to gateways is the paying gateway's fee on what it delivered (to the msat of rounding)
      const gatewayCost = p1 - i1;
      const oneFee = lnv2FeeMsat(gw1.sendFeeDefault, i1);
      assert.ok(gatewayCost >= oneFee && gatewayCost - oneFee <= 1n, `the recipient paid ${gatewayCost} msat to gateways, one fee is ${oneFee}`);
      // and the federation's fee once per attempt: the re-send's input and output (the first contract's is in the settlement)
      const fedCost = p0 - p1;
      const fedFees = lnv2FeeMsat(FED, p0) + lnv2FeeMsat(FED, p1);
      assert.ok(fedCost >= fedFees && fedCost - fedFees <= 1n, `the re-send cost ${fedCost} msat besides the gateway, the federation fees are ${fedFees}`);
      // the paying gateway was handed exactly the re-send contract
      const pay = port.gatewayPayments.find((x) => x.paymentHash === a1.paymentHash);
      assert.ok(pay && pay.gateway === a1.gatewayUrl && BigInt(pay.amountMsat) === p1, 'the paying gateway was not handed the re-send contract');
    }
  } finally { await w.close(); }
});
