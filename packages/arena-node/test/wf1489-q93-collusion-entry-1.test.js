// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q93 (collusion and chains): IN A 2-OF-2 MARKET ONE BATCH LEADER ALONE GETS A BACK-DATED BATCH SIGNED BY THE HONEST SEAT
// (bypass of #1150 through #2103's late signature).
// #lateSign signs a set on a void ask once it carries n - needed + 1 seats' signatures, k's leader counted - "at least one of them honest,
// so the set was signed at its cutoff, not back-dated". In a 2-of-2 round (receiptsNeeded(2) = 2) that is 2 - 2 + 1 = 1: the leader's own
// signature. So a faulty leader keeps its batch k (holding its colluding player's order) to itself past its cutoff - the honest seat stays
// ABSENT at k - and once the market is closed and the outcome is seen, it posts one void ask carrying the record: the honest seat signs it
// "late", with the maxLagMs check skipped, and k is certified 2-of-2. If the outcome went the other way the leader never sends it. A free
// option on the market's fills: exactly the back-dated k #1150 closed.
// SAFE BEHAVIOUR: a set signed by nobody but its own leader is never signed late by the other seat long after its cutoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q93c1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q93c1${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 q93 collusion entry 1: a 2-of-2 leader alone must not get its batch signed late, long after its cutoff', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  try {
    const R = await order(0, YES, 70);   // the colluding player's order
    const S = await order(1, NO, 35);    // an honest resting order
    let k = Math.floor(testNow() / B) + 1;
    const L = w.nodes.find((d) => d.orderBook.leads(w.rid, k));
    const H = w.nodes.find((d) => d !== L);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    // the leader signs its set at the cutoff and keeps it to itself
    const ids = [toHex(R.eid), toHex(S.eid)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    const record = { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
    // ... until long after the cutoff (and past the market's entry close): the outcome is known by now
    const lateBy = Math.max(120000, Number(w.c.entryCloseMs) + 60000 - testNow());
    skipTo(testNow() + lateBy);
    // a direct POST /batch is refused for its lag (#1150) - the guard holds on that door
    const direct = await fetch(`${base(H)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) });
    const directText = `${direct.status} ${(await direct.text()).slice(0, 120)}`;
    // the same set on a void ask, signed by the leader alone
    const ask = { ...L.orderBook.voidAskFor(w.rid, k, record), record, sigs: [] };
    const r = await fetch(`${base(H)}/batch-void-ask?round=${rid}&k=${k}`, { method: 'POST', body: JSON.stringify(ask) });
    const body = await r.text();
    let got = {}; try { got = JSON.parse(body); } catch {}
    // with that signature the leader holds both: the certificate puts the back-dated batch in the book at both seats
    let certText = 'not tried';
    if (got.signed) {
      const cert = { record, sigs: [{ seat: toHex(L.round.pubkey), signature: record.leaderSig }, { seat: got.seat, signature: got.signed }] };
      const cr = await fetch(`${base(H)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify(cert) });
      certText = `${cr.status} ${(await cr.text()).slice(0, 120)}`;
    }
    const stateAtH = H.orderBook.batchState(w.rid, k);
    console.log('  MEASURED q93-collusion-entry-1:', JSON.stringify({ k, lagMs: testNow() - (k + 1) * B, maxLagMs: H.orderBook.maxLagMs, direct: directText, voidAsk: `${r.status} ${body.slice(0, 120)}`, certificate: certText, stateAtH }));
    assert.ok(!got.signed, `the honest seat signed batch ${k} ${testNow() - (k + 1) * B} ms after its cutoff (maxLagMs ${H.orderBook.maxLagMs}) on the leader's word alone: the leader can now certify a back-dated batch 2-of-2`);
  } finally { await w.close(); }
});
