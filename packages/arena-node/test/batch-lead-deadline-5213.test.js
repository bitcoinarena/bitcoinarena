// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213, one deadline for the work before k's set (spec rulings 15957, 15989, 16071, 16077): in the last slot k, the decisions of k-1 and k-2
// end by k's deadline whatever is slow - a refresh, a poll of k-1's leader, a void ask queued behind a certificate, a first proposal - and the fresh
// order certifies in k at every seat, with nothing filled twice and lead() back before k's limit. And a k its own leader holds DECLINED is not skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world } from './batch-skip-fixture.js';

// a set of batch k led and signed by seat L (no proposals carried: this round's version asks for none)
const setOf = (w, k, L, orders) => {
  const ids = orders.map((o) => toHex(o.eid)).sort();
  const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
  return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
};
const skipRow = (d, rid, k) => d.round.db.prepare('SELECT 1 FROM market_batch_skips WHERE round_id = ? AND k = ?').get(rid, k);

// THE LAST SLOT k of a round with an interval of about 500 ms (maxLag ~2 s), whose close leaves k's fresh order O2 time. O2 is placed early (placing an
// order takes 400-700 ms here) and its arrival at every seat set to just after cutoff(k-1), the time every batch rule reads. With `older`, a third order
// placed before cutoff(k-2) for a set of k-2; O1 arrives just after cutoff(k-2), for k-1.
async function lastSlot({ older = false } = {}) {
  const interval = (close) => { for (let b = 500; b <= 540; b++) if (close % b >= 0.4 * b) return b; return null; };
  const f = await world({ interval });
  const { w, B, leaderOf, order, received, firstReceived } = f;
  assert.ok(B, 'setup: no interval of 500-540 ms fits the close');
  const close = Number(w.c.entryCloseMs), k = Math.floor(close / B);
  const Lk = leaderOf(k), Lp = leaderOf(k - 1), L2 = leaderOf(k - 2);
  assert.ok(Lk.orderBook.cutoffOf(k + 1) > close + B && Lk.orderBook.cutoffOf(k) <= close + B, 'setup: k is the last slot');
  const O0 = older ? await order(3, YES, 53000n) : null;
  const O1 = await order(1, YES, 52000n);
  const O2 = await order(2, NO, 50000n);
  assert.ok(received(O2) < (k - 1) * B, 'setup: the orders are placed before cutoff(k-2)');
  const arrive = (o, ms) => { for (const d of w.nodes) d.round.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run(ms, toHex(o.eid)); };
  arrive(O1, (k - 1) * B + 10);
  arrive(O2, k * B + 20);
  assert.ok(firstReceived(O2) >= k * B && received(O2) < close, 'setup: O2 after cutoff(k-1) and before the close at every seat');
  const [s1, s2, slow, s3] = w.nodes.filter((d) => ![Lk, Lp, L2].includes(d));
  const sign = (r, d) => { const x = d.orderBook.accept(w.rid, r); assert.ok(x.ok, `setup: seat ${w.nodes.indexOf(d)} signs batch ${r.k}: ${x.why}`); return { seat: x.seat, signature: x.signature }; };
  const since = () => testNow() - Lk.orderBook.cutoffOf(k);
  return { ...f, k, Lk, Lp, L2, s1, s2, slow, s3, O0, O1, O2, sign, since };
}

// k's leader, with `delay(url, opts, n)` (n: how many asks of that kind and seat came before) run before each of its requests
const slowed = (s, delay) => {
  const orig = s.Lk.orderBook.fetcher, n = new Map();
  s.Lk.orderBook.fetcher = async (u, o) => {
    const key = String(u).replace(/\?.*/, ''), c = n.get(key) || 0;
    n.set(key, c + 1);
    await delay(String(u), o, c);
    return orig(u, o);
  };
};
const is = (d, url, path) => url.includes(`:${d.port}/batch-${path}?`);

// lead k at +100 ms and check what the brief asks of it: k-1 and k-2 (`decided`) certified at every seat; k certified at every seat with exactly O2;
// every order in one batch at most at every seat; lead() back before k's limit (rulings 16093, 16094: maxLag, and the same seat's next turn)
async function leadAndCheck(s, name, decided) {
  const { w, k, Lk, at, B, states, certifiedWith, since } = s;
  const limitMs = Math.min(Lk.orderBook.maxLagMs, w.nodes.length * B);
  await at((k + 1) * B + 100);
  const got = await Lk.orderBook.lead(w.rid, k);
  const endedMs = since();
  console.log(`  MEASURED #5213 deadline ${name}:`, JSON.stringify({ B, ok: got.ok, why: got.why, endedMs, limitMs, timings: got.timings,
    decided: (got.decided || []).map((d) => `${d.k}:${d.state}`), k: states(k).join(',') }));
  for (const j of decided) assert.deepEqual(states(j), Array(7).fill('CERTIFIED'), `batch ${j} is not certified at every seat: ${states(j).join(',')}`);
  certifiedWith(got, k, [toHex(s.O2.eid)]);
  assert.deepEqual(states(k), Array(7).fill('CERTIFIED'), `batch ${k} is not certified at every seat: ${states(k).join(',')}`);
  for (const d of w.nodes) {
    const seen = new Map();
    for (const r of d.round.db.prepare('SELECT k, record FROM market_batches WHERE round_id = ?').all(Buffer.from(w.rid))) for (const o of JSON.parse(r.record).orders) seen.set(o, [...(seen.get(o) || []), r.k]);
    for (const [o, ks] of seen) assert.equal(ks.length, 1, `seat ${w.nodes.indexOf(d)} holds order ${o.slice(0, 16)} in batches ${ks.join(', ')}`);
  }
  assert.ok(endedMs < limitMs, `lead(k) ended ${endedMs} ms after k's cutoff, past its limit ${limitMs} ms`);
}

// 1: TWO PENDING BATCHES. Five seats signed k-2 {O0}; two of them hold its certificate (delivered early) and signed k-1 {O1}. The signatures of k's
// leader and of one slow seat arrive while k collects its proposals, so its first look holds four of k-2's five. k-2's leader answers its first proposal
// in 390 ms, the slow seat each void ask in 820 ms. A refresh kept from running reserved a full second and voided both in turn: k refused at +2197 ms.
test('#5213 (deadline 1): two pending batches, k-2 short of one signature in the first look and a slow void ask: the fresh order certifies in k', { timeout: 170000 }, async () => {
  const s = await lastSlot({ older: true });
  const { w, B, k, Lk, Lp, L2, s1, s2, slow, s3, O0, O1, sign } = s;
  try {
    skipTo((k - 1) * B + 20);
    const prior = setOf(w, k - 2, L2, [O0]);
    const sigs = [L2, s2, s3].map((d) => sign(prior, d));
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k - 2), orderIds: prior.orders });
    sigs.push(...[Lk, slow].map((d) => ({ seat: toHex(d.round.pubkey), signature: toHex(schnorr.sign(id, d.round.identity.secret)) })));
    for (const d of [Lp, s1]) { const x = d.orderBook.certify(w.rid, { record: prior, sigs }); assert.ok(x.ok, `setup: seat ${w.nodes.indexOf(d)} holds k-2 certified: ${x.why}`); }
    skipTo(k * B + 30);
    const prev = setOf(w, k - 1, Lp, [O1]);
    for (const d of [Lp, s1]) sign(prev, d);
    slowed(s, async (url, o, n) => {
      if (is(L2, url, 'proposal')) {
        if (n === 0) { await wait(140); for (const d of [Lk, slow]) sign(prior, d); await wait(250); } else await wait(30);
      }
      if (is(slow, url, 'void-ask')) await wait(820);
    });
    await leadAndCheck(s, 'two pending', [k - 2, k - 1]);
  } finally { await w.close(); }
});

// 2: THE POLL. k-1's leader fails k's first ask after 670 ms; the retry takes 730 ms, and five seats sign k-1 while it runs. k's first look named none
// of them, so the void ask after the retry carried one signature and waited 750 ms for a seat that never signed: k signed at +2312 ms.
test('#5213 (deadline 2): k-1\'s leader fails the first ask and five seats sign k-1 during the retry: the fresh order certifies in k', { timeout: 170000 }, async () => {
  const s = await lastSlot();
  const { w, B, k, Lp, L2, s1, s2, slow, s3, O1, sign } = s;
  try {
    skipTo(k * B + 30);
    const prev = setOf(w, k - 1, Lp, [O1]);
    slowed(s, async (url, o, n) => {
      if (is(Lp, url, 'proposal')) {
        if (n === 0) { await wait(670); throw new Error('offline'); }
        if (n === 1) for (const d of [Lp, s1, s2, L2, s3]) sign(prev, d);
        await wait(730);
      }
      if (is(slow, url, 'void-ask')) await wait(750);
    });
    await leadAndCheck(s, 'poll', [k - 1]);
  } finally { await w.close(); }
});

// 3: A VOID ASK QUEUED BEHIND A CERTIFICATE. Five seats signed k-2 {O0} and only its leader holds the certificate; that seat and two others signed k-1
// {O1}. k-2 certifies from the first look, and its certificate to the slow seat takes 820 ms; that seat's void ask of k-1, behind it in its lane,
// started at +1335 ms and was answered in 850 ms: k signed at +2228 ms.
test('#5213 (deadline 3): a slow certificate of k-2 ahead of a seat\'s void ask of k-1: the fresh order certifies in k', { timeout: 170000 }, async () => {
  const s = await lastSlot({ older: true });
  const { w, B, k, Lk, Lp, L2, s1, s2, slow, s3, O0, O1, sign } = s;
  try {
    skipTo((k - 1) * B + 20);
    const prior = setOf(w, k - 2, L2, [O0]);
    const sigs = [L2, Lk, s2, slow, s3].map((d) => sign(prior, d));
    { const x = L2.orderBook.certify(w.rid, { record: prior, sigs }); assert.ok(x.ok, `setup: k-2's leader holds it certified: ${x.why}`); }
    skipTo(k * B + 30);
    const prev = setOf(w, k - 1, Lp, [O1]);
    for (const d of [Lp, s1, L2]) sign(prev, d);
    slowed(s, async (url, o, n) => {
      if (is(slow, url, 'proposal')) await wait(n === 0 ? 400 : 40);
      if (is(slow, url, 'certificate') && n === 0) await wait(820);
      if (is(slow, url, 'void-ask')) await wait(850);
    });
    await leadAndCheck(s, 'queued', [k - 2, k - 1]);
  } finally { await w.close(); }
});

// 4: A FIRST PROPOSAL NEAR THE TIMEOUT. Three seats signed k-1 {O1}; one seat answers k's first ask in 955 ms and its void ask in 980 ms. No poll and
// nothing queued: the void ask started at +1072 ms and waited for that seat, and k signed at +2072 ms.
test('#5213 (deadline 4): one seat 955 ms on the first proposal and 980 ms on the void ask: the fresh order certifies in k', { timeout: 170000 }, async () => {
  const s = await lastSlot();
  const { w, B, k, Lp, L2, s1, slow, O1, sign } = s;
  try {
    skipTo(k * B + 30);
    const prev = setOf(w, k - 1, Lp, [O1]);
    for (const d of [Lp, s1, L2]) sign(prev, d);
    slowed(s, async (url, o, n) => {
      if (is(slow, url, 'proposal')) await wait(n === 0 ? 955 : 40);
      if (is(slow, url, 'void-ask')) await wait(980);
    });
    await leadAndCheck(s, 'first proposal', [k - 1]);
  } finally { await w.close(); }
});

// 5: DECLINED. j's leader reported O2 for j and then signed a set {O1} of j outside lead(); a void ask of that set after the next cutoff found j ABSENT
// there, and it declined (the set leaves out its report). lead(j) with j-1's leader unreachable answered SKIPPED and wrote a skip for a declined j.
test('#5213 (deadline 5): lead(j) of a j its own leader holds DECLINED, j-1\'s leader unreachable: it answers DECLINED and writes no skip', { timeout: 170000 }, async () => {
  const s = await lastSlot();
  const { w, B, k, O1, O2, leaderOf, rid } = s;
  try {
    const j = k - 1, L = leaderOf(j), down = leaderOf(j - 1);
    for (const d of w.nodes) d.round.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run(j * B - 20, toHex(O2.eid));
    skipTo((j + 1) * B + 10);
    assert.ok(L.orderBook.proposal(w.rid, j).orders.includes(toHex(O2.eid)), 'setup: j\'s leader reports O2 for j');
    skipTo((j + 2) * B + 10);
    const record = setOf(w, j, L, [O1]);
    const x = L.orderBook.voidAsk(w.rid, j, { ...leaderOf(j + 1).orderBook.voidAskFor(w.rid, j, record), record, sigs: [] });
    assert.ok(x.ok && x.declined, `setup: j's leader declines j: ${JSON.stringify(x).slice(0, 200)}`);
    assert.equal(L.orderBook.batchState(w.rid, j), 'DECLINED');
    const orig = L.orderBook.fetcher;
    L.orderBook.fetcher = async (u, o) => { if (String(u).includes(`:${down.port}/`)) throw new Error('unreachable'); return orig(u, o); };
    assert.ok(testNow() - L.orderBook.cutoffOf(j - 1) < L.orderBook.maxLagMs, 'setup: still inside j-1\'s maxLag');
    const got = await L.orderBook.lead(w.rid, j);
    console.log('  MEASURED #5213 deadline declined:', JSON.stringify({ ok: got.ok, state: got.state, why: got.why }));
    assert.equal(got.state, 'DECLINED', `lead(j) answered ${got.state}: ${got.why}`);
    assert.equal(got.ok, false);
    assert.equal(L.orderBook.batchState(w.rid, j), 'DECLINED');
    assert.ok(!skipRow(L, rid, j), 'a skip row was written for a declined j');
  } finally { await w.close(); }
});
