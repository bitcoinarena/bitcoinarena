// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 state-machine audit round 7 (settle): A DONATION SEND WHOSE TWO GATEWAYS EACH LET ONE ATTEMPT EXPIRE IS NEVER SENT AGAIN.
// nextGateway (winnings-send.js) excludes every gateway any earlier attempt of the entry used. With the two gateways a paying round's
// federation has (§23.6), attempt 0 through A and attempt 1 through B both expiring unpaid (a recipient wallet offline for two expiry
// windows, a gateway down for one and the other's route failing) leaves attempt 1's contract expired under the committee key, and every
// sweep after that answers "no other live gateway to re-send through" - for good, though both gateways are live and paying again.
// RULED SINCE (kanban #4330 step 3, ruling #4359 (4)): a re-send never returns to a gateway (a seat) that already failed this payout; none left
// is HELD. So with the two seated gateways each failed once, the share is HELD - never sent a third time through a failed gateway, nothing paid
// twice - and the test now holds that, where it held the old third attempt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort, TWO_GATEWAYS } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };

test('wf1489-sm7-settle-1 (#4330): a donation share whose attempt through each of the two seated gateways expired unpaid is HELD, never re-sent through a failed gateway', async () => {
  const port = lockPort();
  // GATEWAYS THAT DO NOT PAY: each asked with the committee's auth answers unpaid (the fixture's gatewayDown holds one URL only)
  const down = new Set(TWO_GATEWAYS.map((g) => g.url));
  const send = port.send.bind(port);
  // and no gateway claims a contract past its expiration (LNv2: only the refund key moves it then)
  port.send = async (a) => (a && a.auth && (down.has(a.gateway) || BigInt(a.expiration) <= BigInt(port.height))
    ? { ...(await send({ ...a, auth: null })), sent: false, why: `${a.gateway} did not pay` } : send(a));
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  try {
    await lockAndPlay(w, WALKER, { noMarks: true });
    await closeRound(w);
    const st = await untilSettled(w, 90000);
    assert.equal(st.state, 'ACCEPTED', st.why);
    const sends = () => proposerOf(w).round.sendPlansOf(w.rid).filter((r) => r.donation);
    await wait(2000);
    assert.ok(sends().length && sends().every((r) => r.state !== 'PAID'));

    const firstOf = new Map(sends().map((r) => [toHex(r.entryId), r.gatewayUrl]));
    // attempt 0 (through its first seated gateway) expires; the re-send goes through the other - and that does not pay either
    port.height += 1500;
    for (const stop = Date.now() + 60000; Date.now() < stop; await wait(250)) {
      const s = sends();
      if (s.length && s.every((r) => r.attempt === 1 && r.state === 'SENDING')) break;
    }
    const mid = sends();
    console.log('  FACTS (attempt 1 through B, B down):', JSON.stringify(mid.map((r) => [r.attempt, r.state, r.gatewayUrl])));
    assert.ok(mid.every((r) => r.attempt === 1 && r.state === 'SENDING'), 'the first re-send did not go out');
    assert.ok(mid.every((r) => r.gatewayUrl !== firstOf.get(toHex(r.entryId)) && TWO_GATEWAYS.some((g) => g.url === r.gatewayUrl)),
      'a first re-send did not go through the other seated gateway');

    // attempt 1 expires too; now both gateways pay again
    port.height += 1500;
    await wait(3000);
    down.clear();
    let after = [];
    // several sweeps (winningsEveryMs 300) with both gateways paying again
    await wait(5000);
    after = sends();
    const all = proposerOf(w).round.sendAttemptsOf(w.rid).filter((r) => r.donation);
    const why = all.map((r) => [r.attempt, r.state, r.gatewayUrl.slice(7, 11), r.why.slice(0, 80)]);
    console.log('  FACTS (both live again):', JSON.stringify(why), 'payments', port.gatewayPayments.length);
    assert.ok(all.every((r) => r.attempt <= 1), `a share was re-sent a third time through a gateway that already failed it: ${JSON.stringify(why)}`);
    assert.ok(after.every((r) => r.state !== 'PAID'), 'a HELD share was paid through a failed gateway');
    assert.equal(port.gatewayPayments.length, 0, 'a share was paid through a gateway that already failed it');
  } finally { await w.close(); }
});
