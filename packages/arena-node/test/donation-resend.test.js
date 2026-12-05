// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DONATION SEND WHOSE GATEWAY NEVER PAYS (2026-10-01: "test fee payments and donations properly"). Since
// WINNINGS-AUTO no winner is paid by a Lightning send; the send machinery carries a walk-away round's 25% to the
// donation set (each recipient by its Lightning-address send). The re-send it keeps for a gateway that never pays was
// tested on a winner's send, which is gone - so it is tested here on the donation shares:
//   the gateways are down when the shares are sent: nothing is paid; past each contract's expiration the
//   contract returns to the committee's key and is re-sent through the next seated gateway of that share's order - never
//   the one its attempt 0 failed through (kanban #4330 step 3, rulings #4359 (4), #4417) - every recipient PAID once,
//   the seats' 75% untouched by it. Each share has its own order (H(tag || payout id || seat)), so both gateways start down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort, TWO_GATEWAYS } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };

test('a walk-away\'s donation shares, their gateway down: unpaid, then past expiry refunded to the committee and re-sent through the next seated gateway - each recipient paid once', async () => {
  const port = lockPort();
  // GATEWAYS THAT DO NOT PAY (kanban #4330): each asked with the committee's auth answers unpaid while down; and none claims a contract past
  // its expiration (LNv2: only the refund key moves it then)
  const down = new Set(TWO_GATEWAYS.map((g) => g.url));
  const send = port.send.bind(port);
  port.send = async (a) => (a && a.auth && (down.has(a.gateway) || BigInt(a.expiration) <= BigInt(port.height))
    ? { ...(await send({ ...a, auth: null })), sent: false, why: `${a.gateway} did not pay` } : send(a));
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  try {
    await lockAndPlay(w, WALKER, { noMarks: true });
    await closeRound(w);
    const st = await untilSettled(w, 90000);
    assert.equal(st.state, 'ACCEPTED', st.why);
    const donationSends = () => proposerOf(w).round.sendPlansOf(w.rid).filter((r) => r.donation);
    await wait(2000);
    const before = donationSends();
    console.log('  FACTS (gateway down):', JSON.stringify({ sends: before.map((r) => [r.address.slice(0, 20), r.state]), gatewayPayments: port.gatewayPayments.length }));
    assert.equal(before.length, TEST_DONATION_SET_REGTEST.recipients.length, 'not one send per donation recipient');
    assert.ok(before.every((r) => r.state !== 'PAID'), 'a donation share was paid through a gateway that does not pay');
    assert.equal(port.gatewayPayments.length, 0);

    // PAST THE CONTRACTS' EXPIRATION: the federation's height moves on, and the sweep re-sends.
    const firstOf = new Map(before.map((r) => [toHex(r.entryId), r.gatewayUrl]));
    assert.ok(before.every((r) => TWO_GATEWAYS.some((g) => g.url === r.gatewayUrl)), 'a share\'s attempt 0 went through no seated gateway');
    port.height += 1500;
    down.clear();
    let after = [];
    for (const stop = Date.now() + 60000; Date.now() < stop; await wait(250)) {
      after = donationSends();
      if (after.length && after.every((r) => r.state === 'PAID')) break;
    }
    const resends = port.settlements.filter((x) => x.refunds && x.refunds.length);
    const resend = resends[0];
    console.log('  FACTS (re-sent):', JSON.stringify({ sends: after.map((r) => [r.address.slice(0, 20), r.state, r.attempt]),
      refunds: resends.map((x) => x.refunds.length), payments: port.gatewayPayments.map((x) => x.gateway) }));
    assert.ok(resend, 'no expired donation contract was refunded into a re-send');
    // each expired share refunded once, in one re-send transaction or several
    assert.equal(resends.reduce((t, x) => t + x.refunds.length, 0), TEST_DONATION_SET_REGTEST.recipients.length, 'not every expired share was refunded once');
    for (const p of resends.flatMap((x) => x.payouts.filter((y) => y.sent))) {
      assert.equal(toHex(p.payoutPk), toHex(w.claimPk), 'a re-sent share refunds to someone other than the committee');
      assert.ok(TWO_GATEWAYS.some((g) => g.modulePublicKey.toLowerCase() === p.sent.gatewayPk), 'a re-send is not through a seated gateway');
    }
    // each share's re-send goes through the other seated gateway, never back to the one its attempt 0 failed through (ruling #4359 (4))
    for (const r of after) assert.notEqual(r.gatewayUrl, firstOf.get(toHex(r.entryId)), 'a share was re-sent through the gateway its attempt 0 failed through');
    assert.ok(after.every((r) => r.state === 'PAID'), `not every donation recipient was paid: ${JSON.stringify(after.map((r) => r.state))}`);
    assert.equal(port.gatewayPayments.length, TEST_DONATION_SET_REGTEST.recipients.length, 'a recipient was paid more or less than once');
    assert.ok(port.gatewayPayments.every((x) => after.some((r) => r.paymentHash === x.paymentHash && r.gatewayUrl === x.gateway && r.attempt === 1)),
      'a share was paid by an attempt other than its re-send through the other seated gateway');
    // AND SETTLING AGAIN PAYS NOTHING MORE
    const again = { settlements: port.settlements.length, payments: port.gatewayPayments.length };
    await wait(1500);
    for (const d of [w.a, w.b]) await d.settlements.settle(w.rid);
    assert.deepEqual({ settlements: port.settlements.length, payments: port.gatewayPayments.length }, again, 'a paid donation was sent again');
  } finally { await w.close(); }
});
