// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213, spec ruling 15989 (on the review of the 15957 build): A SKIPPED BATCH COSTS ONE BATCH, AND IT STAYS SKIPPED.
//  1. no chained skips: k's leader asks k-1's leader again within its signing budget before it skips; a k-1 that ended SKIPPED never makes k skip.
//  A. (i) the leader's skip of k is final, kept across a restart: it never leads k again. (ii) a seat never signs k once it signed a batch above k;
//     before that, a late k carrying every order reported before cutoff(k) is just k led late.
//  B. the last slot before the entry close does not skip: it holds back the orders k-1 may carry (rule D) and books its other orders.
//  C. no order is booked in a later batch than a newer order while it stays threshold-eligible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipBy, skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { OrderBook } from '../src/order-batch.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5213f', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `sf5213${n}`, key: b32(0x50 + n), worldSecret: b32(0) });

async function world({ B = 1000, interval = null } = {}) {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  if (interval) B = interval(Number(w.c.entryCloseMs));
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const rid = Buffer.from(w.rid);
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const at = async (ms) => { while (testNow() < ms) await wait(2); };
  const untilCutoff = (k) => at((k + 1) * B + 20);
  const order = (n, pick, price) => lockAndPlay(w, player(n), { noMarks: true, pick, order: { price } });
  // when each seat holding the order took it as tradable (a seat that does not hold it is left out)
  const receivedAt = (o) => w.nodes.map((d) => d.round.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ?').get(toHex(o.eid)))
    .filter(Boolean).map((r) => Number(r.received_ms));
  const received = (o) => Math.max(...receivedAt(o));
  const firstReceived = (o) => Math.min(...receivedAt(o));
  const states = (k) => w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
  // batch k's orders as the seats that hold it store them (an unreachable seat holds none)
  const ordersOf = (k) => { for (const d of w.nodes) { const r = d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k); if (r) return JSON.parse(r.record).orders; } return null; };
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
  // how many proposals seat `d` asks for from now on
  const countAsks = (d) => {
    const n = { asks: 0 }, orig = d.orderBook.fetcher;
    d.orderBook.fetcher = async (u, o) => { if (String(u).includes('/batch-proposal')) n.asks++; return orig(u, o); };
    return n;
  };
  const skippedEverywhere = (got, k) => {
    assert.equal(got.ok, false, `batch ${k} was led while k-1 is pending: ${JSON.stringify(got).slice(0, 200)}`);
    assert.equal(got.state, 'SKIPPED', `batch ${k} is not SKIPPED: ${got.why}`);
    assert.match(String(got.why), /^k-1 pending/);
    assert.deepEqual(states(k), Array(7).fill('ABSENT'), `a seat holds something of the skipped batch ${k}`);
  };
  const certifiedWith = (got, k, want) => {
    assert.equal(got.ok, true, `batch ${k}: ${got.why}`);
    assert.equal(got.certified, true, `batch ${k} was not certified: ${(got.refused || []).join(' | ')}`);
    assert.ok(states(k).filter((x) => x === 'CERTIFIED').length >= 5, `batch ${k} is not certified at the threshold: ${states(k).join(',')}`);
    assert.deepEqual(ordersOf(k), [...want].sort(), `batch ${k} does not carry exactly the orders it should`);
  };
  return { w, B, rid, leaderOf, at, untilCutoff, order, received, firstReceived, states, ordersOf, forge, countAsks, skippedEverywhere, certifiedWith };
}

// Review finding 1: at the production 500 ms interval the seat leading k-1 is unreachable - every ask to it fails after 710 ms, inside the 1 s fetch
// timeout - so it leads nothing and each leader's asks take ~710 ms. Each leader, started at its cutoff + 30 ms, found its predecessor still
// collecting (`leading`) and skipped on that stale answer, though the predecessor had ended by then: five SKIPPED in a row.
test('#5213 (15989 point 1): an unreachable k-1 leader (asks fail after 710 ms, 500 ms interval, five leaders at cutoff + 30 ms) skips at most one batch', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, at, order, received, ordersOf, states } = await world({ B: 500 });
  try {
    const O = await order(1, YES, 52000n);
    const k = Math.floor(received(O) / B) + 2;
    const down = leaderOf(k - 1);
    for (const d of w.nodes.filter((x) => x !== down)) {
      const orig = d.orderBook.fetcher;
      d.orderBook.fetcher = async (u, o) => { if (!String(u).includes(`:${down.port}/`)) return orig(u, o); await wait(710); throw new Error('unreachable'); };
    }
    const led = [], ends = [];
    for (let j = k; j < k + 5; j++) {
      await at((j + 1) * B + 30);
      led.push(leaderOf(j).orderBook.lead(w.rid, j).catch((e) => ({ ok: false, why: e.message })).then((g) => { ends[j - k] = testNow() - (j + 1) * B; return g; }));
    }
    const got = await Promise.all(led);
    // each lead's outcome and when it ended, in ms after its own cutoff
    const outcomes = got.map((g, i) => `${k + i}:${g.state || (g.ok ? (g.certified ? 'CERTIFIED' : g.empty ? 'EMPTY' : 'UNCERTIFIED') : 'REFUSED')}@+${ends[i]}${g.why ? ` (${g.why.slice(0, 120)})` : ''}`);
    console.log('  MEASURED #5213 chain:', JSON.stringify(outcomes));
    assert.ok(got.filter((g) => g.state === 'SKIPPED').length <= 1, `one unreachable k-1 leader skipped more than one batch: ${outcomes.join(' | ')}`);
    const booked = got.findIndex((g) => g.ok && g.certified);
    assert.ok(booked >= 0 && booked <= 1, `the order is not certified in k or k+1: ${outcomes.join(' | ')}`);
    assert.deepEqual(ordersOf(k + booked), [toHex(O.eid)]);
    assert.ok(states(k + booked).filter((x) => x === 'CERTIFIED').length >= 5);
  } finally { await w.close(); }
});

// Review finding 2 and ruling A (i): the leader skipped k with k-1 pending; once k-1's maxLag had passed (before any batch above k), the same lead(k)
// came out certified - a SKIPPED batch turned CERTIFIED. The skip is final at the leader and kept in its store: a new OrderBook on it (a restart)
// does not lead k again, asks no seat, and k stays ABSENT everywhere; k+1 carries the order.
test('#5213 (15989 A i): the leader\'s skip of k survives a restart - lead(k) again after k-1\'s maxLag asks nobody and stays SKIPPED', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, at, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    const k = Math.floor(received(O1) / B) + 1;
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    const L = leaderOf(k);
    skippedEverywhere(await L.orderBook.lead(w.rid, k), k);
    // k-1's maxLag has passed (no seat signs a set of it now), k's has not: before the ruling lead(k) certified here
    await at(k * B + L.orderBook.maxLagMs + 100);
    const old = L.orderBook;
    const again = new OrderBook(L.round, { plugins: old.plugins, peersFor: old.peersFor, fetcher: old.fetcher, now: old.now, intervalMs: old.intervalMs,
      feesFor: old.feesFor, poolCapFor: old.poolCapFor });
    const n = { asks: 0 }, fetcher = again.fetcher;
    again.fetcher = async (u, o) => { if (String(u).includes('/batch-proposal')) n.asks++; return fetcher(u, o); };
    skippedEverywhere(await again.lead(w.rid, k), k);
    assert.equal(n.asks, 0, 'the restarted leader asked for proposals of the batch it skipped');
    await untilCutoff(k + 1);
    certifiedWith(await leaderOf(k + 1).orderBook.lead(w.rid, k + 1), k + 1, [toHex(O1.eid)]);
  } finally { await w.close(); }
});

// Ruling A: after k+1 is certified (carrying k's held orders) a retried lead(k) gets no signature - its leader does not lead it again, and a set of k
// its leader's key signs is refused by every seat that signed k+1 (a seat never signs k once it signed a batch above k).
test('#5213 (15989 A): a retried lead(k) after k+1 is certified gets no signatures, and a set of k reaching the k+1 signers is refused', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, untilCutoff, order, received, forge, countAsks, skippedEverywhere, certifiedWith, states } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    const k = Math.floor(received(O1) / B) + 1;
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    const L = leaderOf(k);
    skippedEverywhere(await L.orderBook.lead(w.rid, k), k);
    // the seats' signed proposals for k, which name O1 (what a set of k shows, ruling #4361 (b))
    const reports = w.nodes.map((d) => d.orderBook.proposal(w.rid, k)).map((p) => ({ seat: p.seat, orders: p.orders, ...(p.events ? { events: p.events } : {}), signature: p.signature }));
    await untilCutoff(k + 1);
    certifiedWith(await leaderOf(k + 1).orderBook.lead(w.rid, k + 1), k + 1, [toHex(O1.eid)]);
    const n = countAsks(L);
    skippedEverywhere(await L.orderBook.lead(w.rid, k), k);
    assert.equal(n.asks, 0, 'the leader led the batch it skipped again');
    // a leader without the rule hands out a set of k anyway (O1, before k's cutoff): no seat that signed k+1 signs it
    const ids = [toHex(O1.eid)], id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    const record = { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports };
    const signers = w.nodes.filter((d) => d.round.db.prepare('SELECT own_sig FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k + 1)?.own_sig);
    assert.ok(signers.length >= 5, 'setup: k+1 signed by the threshold');
    for (const d of signers) {
      const a = d.orderBook.accept(w.rid, record);
      assert.equal(a.ok, false, `seat ${w.nodes.indexOf(d)} signed k after it signed k+1`);
      assert.match(String(a.why), /signs no batch below one it holds|skipped batch/, `seat ${w.nodes.indexOf(d)} refused k for another reason`);
    }
    assert.ok(states(k).every((x) => x === 'ABSENT'), `k is held somewhere: ${states(k).join(',')}`);
  } finally { await w.close(); }
});

// Ruling A, the other side: before any seat signed a batch above k, a k led late that carries every order reported before cutoff(k) is just k led late -
// it certifies, and k+1 does not carry its orders again. (The leader here is one without rule A (i): its skip is not kept.)
test('#5213 (15989 A): a lead(k) retried before any higher batch, carrying every order up to cutoff(k), certifies; k+1 does not repeat them', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, at, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith, ordersOf } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    skipBy(2 * B);
    const O2 = await order(2, NO, 50000n);
    const k = Math.floor(received(O2) / B);
    assert.ok(received(O1) < k * B, 'setup: the first order is tradable everywhere before cutoff(k-1)');
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    const L = leaderOf(k);
    skippedEverywhere(await L.orderBook.lead(w.rid, k), k);
    try { L.round.db.prepare('DELETE FROM market_batch_skips WHERE round_id = ? AND k = ?').run(rid, k); } catch { /* a store without the table */ }
    await at(k * B + L.orderBook.maxLagMs + 100);
    certifiedWith(await L.orderBook.lead(w.rid, k), k, [toHex(O1.eid), toHex(O2.eid)]);
    await untilCutoff(k + 1);
    const next = await leaderOf(k + 1).orderBook.lead(w.rid, k + 1);
    assert.equal(next.ok, true, next.why);
    assert.ok(next.empty || !(next.orderIds || []).length, `k+1 carries k's orders again: ${JSON.stringify(next.orderIds)}`);
    assert.equal(ordersOf(k + 1), null);
  } finally { await w.close(); }
});

// Review finding 3 and ruling B: the last batch of the round (its successor's cutoff past entry close + one interval, so no batch can carry for it)
// with k-1 pending was SKIPPED, and the order received in its own interval - after cutoff(k-1), before the close - never traded. It does not skip:
// it holds back what k-1 may carry (orders from before cutoff(k-1), rule D) and books the rest.
test('#5213 (15989 B): the last slot before entry close, with k-1 pending, books its own orders instead of skipping', { timeout: 170000 }, async () => {
  // an interval that puts the close in the middle of the last slot's own interval: [last * B, close) has room for an order
  const interval = (close) => { for (let b = 3000; b < 4000; b++) if (close % b >= 0.45 * b && close % b <= 0.6 * b) return b; return 3000; };
  const { w, B, at, leaderOf, order, firstReceived, received, forge, certifiedWith } = await world({ interval });
  try {
    const close = Number(w.c.entryCloseMs), last = Math.floor(close / B);
    assert.ok(close - last * B >= 0.4 * B, `setup: the last slot's own interval is too short (${close - last * B} ms of ${B})`);
    forge(leaderOf(last - 1), last - 1);
    skipTo(last * B + 20);
    const O2 = await order(2, NO, 50000n);
    assert.ok(firstReceived(O2) >= last * B && received(O2) < close, 'setup: the order is tradable after cutoff(k-1) and before the close at every seat');
    await at((last + 1) * B + 30);
    certifiedWith(await leaderOf(last).orderBook.lead(w.rid, last), last, [toHex(O2.eid)]);
  } finally { await w.close(); }
});

// Ruling C and finding 5: an order held by the skip and a newer one land together in k+1 - the very next batch, before k-1 lapses.
test('#5213 (15989 C): k-1 pending, an order before cutoff(k-1) and one after: k is SKIPPED, k+1 carries exactly both', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, untilCutoff, order, received, forge, skippedEverywhere, certifiedWith } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    skipBy(2 * B);
    const O2 = await order(2, NO, 50000n);
    const k = Math.floor(received(O2) / B);
    assert.ok(received(O1) < k * B, 'setup: the first order is tradable everywhere before cutoff(k-1)');
    forge(leaderOf(k - 1), k - 1);
    await untilCutoff(k);
    skippedEverywhere(await leaderOf(k).orderBook.lead(w.rid, k), k);
    await untilCutoff(k + 1);
    certifiedWith(await leaderOf(k + 1).orderBook.lead(w.rid, k + 1), k + 1, [toHex(O1.eid), toHex(O2.eid)]);
  } finally { await w.close(); }
});

// Ruling C needs no new rule: an older order the threshold holds is never overtaken, because no set that leaves it out can be certified - every seat
// that reported it refuses the set (#1330, narrowed only for an order fewer than the threshold of the carried proposals name, #4361 (b)), and those
// are the threshold. O1 is held by five seats, O2 (two intervals newer) by six, and only four hold both (#2103: no set carries the two): the leader's
// set {O2} is refused, O2 is not booked ahead of O1.
test('#5213 (15989 C): a newer order is not booked ahead of an older one the threshold holds, even when no set can carry both', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, untilCutoff, order, received, ordersOf } = await world();
  try {
    const O1 = await order(1, YES, 52000n);
    skipBy(2 * B);
    const O2 = await order(2, NO, 50000n);
    const k = Math.floor(received(O2) / B) + 1;
    assert.ok(received(O1) < (k - 1) * B, 'setup: O1 is older than O2 by an interval');
    const L = leaderOf(k), others = w.nodes.filter((d) => d !== L);
    // two seats never verified O1's locks, one other never verified O2's: O1 at 5 seats, O2 at 6, both at 4
    const unhold = (d, o) => {
      d.round.db.prepare('DELETE FROM market_orders WHERE order_id = ?').run(toHex(o.eid));
      d.round.db.prepare('DELETE FROM stake_locks WHERE entry_id = ?').run(Buffer.from(o.eid));
    };
    unhold(others[0], O1); unhold(others[1], O1); unhold(others[2], O2);
    await untilCutoff(k);
    const got = await L.orderBook.lead(w.rid, k);
    console.log('  MEASURED #5213 C:', JSON.stringify({ ok: got.ok, certified: got.certified, why: got.why, orders: ordersOf(k) }));
    const booked = w.nodes.filter((d) => d.round.db.prepare('SELECT batch FROM market_orders WHERE order_id = ? AND batch IS NOT NULL').get(toHex(O2.eid)));
    assert.ok(!(got.ok && got.certified && !(got.orderIds || []).includes(toHex(O1.eid))), `O2 was certified without O1: ${JSON.stringify(got.orderIds)}`);
    assert.equal(booked.length, 0, 'a seat booked the newer order while the older one waits');
  } finally { await w.close(); }
});
