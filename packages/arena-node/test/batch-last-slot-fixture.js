// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world } from './batch-skip-fixture.js';
import { proposalsFor } from './lock-round-fixture.js';

// a set of batch k led and signed by seat L, carrying every seat's proposal of its orders as lead() does (RULED #5533 (a): a late signer needs them)
export const setOf = (w, k, L, orders) => {
  const ids = orders.map((o) => toHex(o.eid)).sort();
  const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
  return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, k, ids) };
};

// THE LAST SLOT k of a round with an interval of about 500 ms (maxLag ~2 s), whose close leaves k's fresh order O2 time. O2 is placed early (placing an
// order takes 400-700 ms here) and its arrival at every seat set to just after cutoff(k-1), the time every batch rule reads. With `older`, a third order
// placed before cutoff(k-2) for a set of k-2; O1 arrives just after cutoff(k-2), for k-1.
export async function lastSlot({ older = false } = {}) {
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
export const slowed = (s, delay) => {
  const orig = s.Lk.orderBook.fetcher, n = new Map();
  s.Lk.orderBook.fetcher = async (u, o) => {
    const key = String(u).replace(/\?.*/, ''), c = n.get(key) || 0;
    n.set(key, c + 1);
    await delay(String(u), o, c);
    return orig(u, o);
  };
};
export const is = (d, url, path) => url.includes(`:${d.port}/batch-${path}?`);

// lead k at +100 ms and check what the brief asks of it: k-1 and k-2 (`decided`) certified at every seat; k certified at every seat with exactly O2;
// every order in one batch at most at every seat; lead() back before k's limit (rulings 16093, 16094: maxLag, and the same seat's next turn).
// `start`: lead k that long after its cutoff. `settle`: k's certificate may still be on its way when lead() is back (it goes on without the lead):
// every seat holds k signed or certified then, and certified soon after. `want`: the orders k carries (O2 alone by default).
export async function leadAndCheck(s, name, decided, { start = 100, settle = false, want = [s.O2] } = {}) {
  const { w, k, Lk, at, B, states, certifiedWith, since } = s;
  const limitMs = Math.min(Lk.orderBook.maxLagMs, w.nodes.length * B);
  await at((k + 1) * B + start);
  const got = await Lk.orderBook.lead(w.rid, k);
  const endedMs = since();
  console.log(`  MEASURED #5213 deadline ${name}:`, JSON.stringify({ B, ok: got.ok, why: got.why, endedMs, limitMs, timings: got.timings,
    decided: (got.decided || []).map((d) => `${d.k}:${d.state}`), k: states(k).join(',') }));
  if (settle) {
    const held = states(k);
    assert.ok(held.every((x) => ['SIGNED', 'CERTIFIED'].includes(x)), `a seat holds k neither signed nor certified at k's return: ${held.join(',')}`);
    for (let t = 0; t < 300 && ![k, ...decided].every((j) => states(j).every((x) => x === 'CERTIFIED')); t++) await wait(10);
  }
  for (const j of decided) assert.deepEqual(states(j), Array(7).fill('CERTIFIED'), `batch ${j} is not certified at every seat: ${states(j).join(',')}`);
  certifiedWith(got, k, want.map((o) => toHex(o.eid)));
  assert.deepEqual(states(k), Array(7).fill('CERTIFIED'), `batch ${k} is not certified at every seat: ${states(k).join(',')}`);
  onceEach(w);
  assert.ok(endedMs < limitMs, `lead(k) ended ${endedMs} ms after k's cutoff, past its limit ${limitMs} ms`);
}

// every order in one batch at most, at every seat
export function onceEach(w) {
  for (const d of w.nodes) {
    const seen = new Map();
    for (const r of d.round.db.prepare('SELECT k, record FROM market_batches WHERE round_id = ?').all(Buffer.from(w.rid))) for (const o of JSON.parse(r.record).orders) seen.set(o, [...(seen.get(o) || []), r.k]);
    for (const [o, ks] of seen) assert.equal(ks.length, 1, `seat ${w.nodes.indexOf(d)} holds order ${o.slice(0, 16)} in batches ${ks.join(', ')}`);
  }
}

// THE RE-REVIEW OF w3v6 (kanban #5213): k-1 {O1} signed by four seats, k's leader among them - so k's leader cannot sign it late itself for the fifth,
// and only the three seats that signed nothing can. k-1's leader answers its proposals slowly.
export const fourSigned = (s) => { skipTo(s.k * s.B + 30); const prev = setOf(s.w, s.k - 1, s.Lp, [s.O1]); for (const d of [s.Lp, s.s1, s.L2, s.Lk]) s.sign(prev, d); };
export const slowProposals = (s, ms) => slowed(s, async (url, o, n) => { if (is(s.Lp, url, 'proposal')) await wait(ms(n)); });
