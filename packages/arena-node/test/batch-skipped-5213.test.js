// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213, spec ruling 15957: WHILE BATCH k-1 IS PENDING, BATCH k IS SKIPPED. k-1's own leader lists a pending k-1 whose set never certifies
// (its leaderSig is junk), so k's leader cannot tell whether k-1's set is still on its way (#4357 option D). It used to hold back the orders
// received before cutoff(k-1) and lead k with the rest: with another order its own sign guard refused that set (ok:false), with none it made
// an empty set. Now k carries no order and comes out SKIPPED ("k-1 pending"), every seat holds k ABSENT, and the next batch led carries the
// held orders and k's together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipBy, skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5213', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 1000;
const player = (n) => ({ ...LOSER, name: `sk5213${n}`, key: b32(0x30 + n), worldSecret: b32(0) });

async function world() {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k) => { while (testNow() < (k + 1) * B + 20) await wait(5); };
  const order = (n, pick, price) => lockAndPlay(w, player(n), { noMarks: true, pick, order: { price } });
  // the latest moment any seat took the order as tradable
  const received = (o) => Math.max(...w.nodes.map((d) => Number(d.round.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ?').get(toHex(o.eid)).received_ms)));
  const rowsOf = (k) => w.nodes.map((d) => d.round.db.prepare('SELECT COUNT(*) AS n FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k).n);
  const ordersOf = (k) => { const r = w.nodes[0].round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k); return r ? JSON.parse(r.record).orders : null; };
  // the dishonest seat `bad` leads k-1 and lists a pending k-1 in every proposal it answers: its own pubkey as the leader, a junk signature
  const forge = (bad, kPrev) => {
    for (const d of w.nodes.filter((x) => x !== bad)) {
      const orig = d.orderBook.fetcher;
      d.orderBook.fetcher = async (u, o) => {
        const r = await orig(u, o);
        if (!String(u).includes(`:${bad.port}/batch-proposal`) || !r.ok) return r;
        const body = await r.json();
        body.pending = [...(body.pending || []), { k: String(kPrev), batchId: 'ab'.repeat(32), ownSig: '11'.repeat(64),
          record: { k: String(kPrev), orders: [], cancels: [], sells: [], leader: toHex(bad.round.pubkey), leaderSig: '22'.repeat(64) } }];
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    }
  };
  const skippedEverywhere = (got, k) => {
    assert.equal(got.ok, false, `batch ${k} was led while k-1 is pending: ${JSON.stringify(got).slice(0, 200)}`);
    assert.equal(got.state, 'SKIPPED', `batch ${k} is not SKIPPED: ${got.why}`);
    assert.match(String(got.why), /^k-1 pending/);
    assert.deepEqual(w.nodes.map((d) => d.orderBook.batchState(w.rid, k)), Array(7).fill('ABSENT'), `a seat holds something of the skipped batch ${k}`);
    assert.deepEqual(rowsOf(k), Array(7).fill(0), `a seat stored a set (an empty one?) for the skipped batch ${k}`);
  };
  const certifiedWith = (got, k, want) => {
    assert.equal(got.ok, true, `batch ${k} after the skipped one: ${got.why}`);
    assert.equal(got.certified, true, `batch ${k} was not certified: ${(got.refused || []).join(' | ')}`);
    assert.ok(w.nodes.filter((d) => d.orderBook.batchState(w.rid, k) === 'CERTIFIED').length >= 5, `batch ${k} is not certified at the threshold`);
    assert.deepEqual(ordersOf(k), [...want].sort(), `batch ${k} does not carry the held orders and k's together`);
  };
  return { w, leaderOf, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith };
}

test('#5213: k-1 pending at its own leader, k has an order of its own too: k is SKIPPED at every seat, and after k-1 lapses the next batch carries both', { timeout: 170000 }, async () => {
  const { w, leaderOf, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    skipBy(2 * B);
    const O2 = await order(2, NO, 50000n);
    const k = Math.floor(received(O2) / B);
    assert.ok(received(O1) < k * B, 'setup: the first order is tradable everywhere before cutoff(k-1)');
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    // before the ruling: the set without O1, refused by the leader's own sign guard - "leaves out order ... reported before the cutoff"
    skippedEverywhere(await leaderOf(k).orderBook.lead(w.rid, k), k);
    // k-1 lapses (#4356, 10 s past its cutoff): the next batch led carries O1 and O2
    skipTo(k * B + 10000 + 50);
    const kN = Math.floor(testNow() / B);
    await untilCutoff(kN);
    certifiedWith(await leaderOf(kN).orderBook.lead(w.rid, kN), kN, [toHex(O1.eid), toHex(O2.eid)]);
  } finally { await w.close(); }
});

test('#5213: k-1 pending at its own leader, k has no order but the held one: k is SKIPPED (no empty batch), and k+1 carries it', { timeout: 170000 }, async () => {
  const { w, leaderOf, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    const k = Math.floor(received(O1) / B) + 1;
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    // before the ruling: an empty set (ok: true, empty: true)
    skippedEverywhere(await leaderOf(k).orderBook.lead(w.rid, k), k);
    // one batch late (ruling 4): k+1, led in its turn, carries the held order - k-1's leader still lists its forged pending k-1
    await untilCutoff(k + 1);
    certifiedWith(await leaderOf(k + 1).orderBook.lead(w.rid, k + 1), k + 1, [toHex(O1.eid)]);
  } finally { await w.close(); }
});
