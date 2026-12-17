// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5255: A BATCH LEADER PUT A SELL ONLY IT HELD INTO ITS SET, AND EVERY OTHER SEAT REFUSED THE SET.
// A player hands one sell to one seat only. When that seat leads the next batch, lead() carried the sell from its own proposal: below
// version 40 a seat signs only an event it took itself (#4261), and from 40 only one that f + 1 of the carried proposals name (#4432 (c)),
// so the batch was not certified. The batch's leader is seat k % n (#leadOnce), so the test picks the batch the lone seat leads.
// SAFE: the batch is certified without the lone sell, which waits unbatched and goes into a later batch once the other seats hold it.
// Harness of wf1489-v1-refute-56-s1-honest (below 40) and wf1489-4261-v40-carried-events (40).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

// the version-40 round keeps the fixture's stock locks (as in wf1489-4261-v40-carried-events)
process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const B = 500;
const cents = (c) => ({ price: BigInt(c) * 1000n });

for (const [label, extra, keyBase] of [['below version 40', {}, 0x60], ['version 40', { protocolVersion: 40, marketKind: 'book' }, 0x70]]) {
  test(`kanban #5255, ${label}: a sell held by the batch's leader only waits for a later batch; the batch is certified without it`, { timeout: 170000 }, async () => {
    const UPDOWN = testAttestedGame({ name: `btc-updown-15m-5255-${keyBase}`, outcomes: [...UP_DOWN_OUTCOMES] });
    const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, ...extra };
    const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
      serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
    skipTo(Number(w.c.committeeTimeMs) + 100);
    for (const d of w.nodes) d.orderBook.intervalMs = B;
    const player = (n) => ({ ...LOSER, name: `ls5255-${keyBase}-${n}`, key: b32(keyBase + n), worldSecret: b32(0) });
    const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
    const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
    const lead = async (k) => { while (testNow() < (k + 1) * B + 20) await wait(5); return leaderOf(k).orderBook.lead(w.rid, k); };
    const sell = (E, nonce) => { const s = { entry: toHex(E.eid), outcome: YES, price: '90000', sharesMsat: '1000', nonce: String(nonce) };
      const id = sellId({ roundId: w.rid, entryId: E.eid, outcome: YES, price: 90000n, sharesMsat: 1000n, nonce: BigInt(nonce) });
      s.signature = toHex(ed25519.sign(id, E.session)); return { s, id: toHex(id) }; };
    const idsOf = (sells) => sells.map((s) => toHex(sellId({ roundId: w.rid, entryId: Buffer.from(s.entry, 'hex'), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })));
    const certifiedSells = (d, k) => { const c = d.orderBook.certificates(w.rid).find((x) => String(x.record.k) === String(k)); return c ? idsOf(c.record.sells) : null; };
    try {
      const P = await order(1, YES, 60); await order(2, NO, 55);
      const b0 = await lead(Math.floor(testNow() / B)); assert.equal(b0.certified, true, b0.why);
      for (const d of w.nodes) assert.ok(d.orderBook.ledger(w.rid).positions.get(toHex(P.eid)).shares[YES] > 0n);

      // batch k is led by seat L: every seat takes the shared sell, only L takes the lone one, both before k's cutoff
      const k = Math.floor(testNow() / B) + 1, L = leaderOf(k);
      const shared = sell(P, 1), lone = sell(P, 2);
      for (const d of w.nodes) assert.ok(d.orderBook.ask(w.rid, 'sell', shared.s).ok);
      assert.ok(L.orderBook.ask(w.rid, 'sell', lone.s).ok);
      assert.ok(testNow() < (k + 1) * B, 'the sells were asked after the cutoff of the batch under test');

      const a = await lead(k);
      console.log('  BATCH k LED BY THE LONE SEAT:', JSON.stringify({ ok: a.ok, certified: a.certified, heldBy: a.heldBy, sells: a.sells, why: a.why, refused: (a.refused || []).slice(0, 1) }));
      assert.equal(a.ok, true, a.why);
      assert.equal(a.certified, true, `the batch led by the seat holding the lone sell is not certified: ${JSON.stringify(a.refused || a.why)}`);
      assert.ok(a.heldBy >= w.needed);
      for (const d of w.nodes) assert.deepEqual(certifiedSells(d, k), [shared.id], 'every seat holds batch k with the shared sell and without the lone one');
      assert.ok(idsOf(L.orderBook.proposal(w.rid, k + 1).sells).includes(lone.id), 'the lone sell no longer waits unbatched at its seat');

      // the lone sell is not lost: once the other seats take it, a later batch carries it
      for (const d of w.nodes) if (d !== L) assert.ok(d.orderBook.ask(w.rid, 'sell', lone.s).ok);
      const k2 = Math.floor(testNow() / B) + 1;
      const b2 = await lead(k2);
      assert.equal(b2.certified, true, b2.why);
      assert.deepEqual(certifiedSells(leaderOf(k2), k2), [lone.id]);
    } finally { await w.close(); }
  });
}
