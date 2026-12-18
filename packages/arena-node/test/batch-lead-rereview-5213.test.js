// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213, the re-review of the w3v4 build (spec rulings 15957, 15989, 16071, 16077):
//  1: in the last slot, a refresh of a pending k-1 leaves the void ask after it its whole timeout inside k's budget - k's fresh order still trades;
//  2: a lead(k) retried after k was voided here answers k VOID and writes no skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world } from './batch-skip-fixture.js';
import { proposalsFor } from './lock-round-fixture.js';

// a set of batch k led and signed by seat L, carrying every seat's proposal of its orders as lead() does (RULED #5533 (a): a late signer needs them)
const setOf = (w, k, L, orders) => {
  const ids = orders.map((o) => toHex(o.eid)).sort();
  const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
  return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, k, ids) };
};
const skipRow = (d, rid, k) => d.round.db.prepare('SELECT 1 FROM market_batch_skips WHERE round_id = ? AND k = ?').get(rid, k);

// 1: the last slot k (no batch after it can be signed). k-1's leader handed its set {O1} to two seats and stopped - 3 of 7 signed it, all could sign it
// late. O2 came after cutoff(k-1) and before the close (placing an order takes 400-700 ms here, more than the slot leaves: O2 is placed earlier
// and its arrival at each seat set to just after cutoff(k-1), the time every batch rule reads). One seat answers k's leader slowly: 450 ms its proposal, 800 ms the refresh, 800 ms the void
// ask. k's leader starts at +100 ms; at +550 its estimate (+1450) let the refresh run to +1350, and the void ask then took to +2150 - past k's maxLag,
// so k refused its own set and O2 never traded.
test('#5213 (re-review 1): the last slot, k-1 signed by 3 of 7 and one seat slow on the refresh and the void ask: the fresh order certifies in k', { timeout: 170000 }, async () => {
  // an interval of about 500 ms (maxLag ~2 s) whose last slot leaves O2 time before the close
  const interval = (close) => { for (let b = 500; b <= 540; b++) if (close % b >= 0.4 * b) return b; return null; };
  const { w, B, at, leaderOf, order, received, firstReceived, states, certifiedWith } = await world({ interval });
  try {
    assert.ok(B, 'setup: no interval of 500-540 ms fits the close');
    const close = Number(w.c.entryCloseMs), k = Math.floor(close / B);
    const Lk = leaderOf(k), Lp = leaderOf(k - 1);
    assert.ok(Lk.orderBook.cutoffOf(k + 1) > close + B && Lk.orderBook.cutoffOf(k) <= close + B, 'setup: k is the last slot');
    const O1 = await order(1, YES, 52000n);
    const O2 = await order(2, NO, 50000n);
    assert.ok(received(O2) < k * B, 'setup: both orders placed before cutoff(k-1)');
    for (const d of w.nodes) d.round.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run(k * B + 20, toHex(O2.eid));
    assert.ok(firstReceived(O2) >= k * B && received(O2) < close, 'setup: O2 after cutoff(k-1) and before the close at every seat');
    const [s1, s2, slow] = w.nodes.filter((d) => d !== Lp && d !== Lk);
    skipTo(k * B + 30);
    const prev = setOf(w, k - 1, Lp, [O1]);
    for (const d of [Lp, s1, s2]) { const a = d.orderBook.accept(w.rid, prev); assert.equal(a.ok, true, `setup: seat ${w.nodes.indexOf(d)} signs k-1: ${a.why}`); }
    assert.equal(states(k - 1).filter((x) => x === 'SIGNED').length, 3, 'setup: 3 of 7 hold k-1 signed');
    const orig = Lk.orderBook.fetcher;
    let proposals = 0;
    Lk.orderBook.fetcher = async (u, o) => {
      const s = String(u);
      if (s.includes(`:${slow.port}/batch-proposal`)) await wait(proposals++ === 0 ? 450 : 800);
      else if (s.includes(`:${slow.port}/batch-void-ask`)) await wait(800);
      return orig(u, o);
    };
    await at((k + 1) * B + 100);
    const got = await Lk.orderBook.lead(w.rid, k);
    console.log('  MEASURED #5213 re-review 1:', JSON.stringify({ B, ok: got.ok, why: got.why, timings: got.timings, endedMs: testNow() - (k + 1) * B, slowProposals: proposals, decided: got.decided }));
    assert.ok(states(k - 1).filter((x) => x === 'CERTIFIED').length >= 5, `k-1 is not decided: ${states(k - 1).join(',')}`);
    certifiedWith(got, k, [toHex(O2.eid)]);
  } finally { await w.close(); }
});

// 2: k's leader signed its set {O} of k, which leaves out R; five seats that reported R for k refused to sign it late and declined it from the next
// cutoff, and k is VOID here. lead(k) retried inside k-1's maxLag with k-1's
// leader failing fast found k-1 "may still come", held no row of k (the void removed it) and wrote a permanent SKIPPED - every retry read it first.
test('#5213 (re-review 2): lead(k) retried after k is void here, k-1\'s leader unreachable: it answers k VOID and writes no skip', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, at, untilCutoff, order, received, states } = await world({ B: 500 });
  try {
    const O = await order(1, YES, 52000n);
    const R = await order(2, NO, 50000n);
    const k = Math.floor(Math.max(received(O), received(R)) / B) + 1;
    await untilCutoff(k);
    const L = leaderOf(k), decliners = w.nodes.filter((x) => x !== L).slice(0, 5);
    for (const d of decliners) assert.ok(d.orderBook.proposal(w.rid, k).orders.includes(toHex(R.eid)), `setup: seat ${w.nodes.indexOf(d)} reports R for k`);
    const recK = setOf(w, k, L, [O]);
    { const a = L.orderBook.accept(w.rid, recK); assert.equal(a.ok, true, `setup: k's leader signs its set: ${a.why}`); }
    await at((k + 2) * B + 10);   // a seat declines k only from the next cutoff
    // the seats' own proposals of k, R in them: a late signer judges the set on the proposals it carries (RULED #5533 (a))
    const ask = { ...leaderOf(k + 1).orderBook.voidAskFor(w.rid, k, recK), record: { ...recK, reports: w.nodes.map((d) => d.orderBook.proposal(w.rid, k)) }, sigs: [] };
    const declines = [];
    for (const d of decliners) {
      const a = await d.orderBook.voidAsk(w.rid, k, ask);
      assert.ok(a.ok && a.declined, `setup: seat ${w.nodes.indexOf(d)} did not decline k: ${JSON.stringify(a).slice(0, 300)}`);
      declines.push({ seat: a.seat, signature: a.declined });
    }
    for (const d of w.nodes) { const v = d.orderBook.applyVoid(w.rid, { k: String(k), declines }); assert.equal(v.ok, true, `setup: seat ${w.nodes.indexOf(d)} holds k void: ${v.why}`); }
    assert.deepEqual(states(k), Array(7).fill('VOID'), 'setup: k is void at every seat');
    const down = leaderOf(k - 1), orig = L.orderBook.fetcher;
    L.orderBook.fetcher = async (u, o) => { if (String(u).includes(`:${down.port}/`)) throw new Error('unreachable'); return orig(u, o); };
    assert.ok(testNow() - L.orderBook.cutoffOf(k - 1) < L.orderBook.maxLagMs, 'setup: still inside k-1\'s maxLag');
    for (let i = 0; i < 2; i++) {
      const again = await L.orderBook.lead(w.rid, k);
      console.log(`  MEASURED #5213 re-review 2 (retry ${i + 1}):`, JSON.stringify({ ok: again.ok, state: again.state, why: again.why }));
      assert.equal(again.state, 'VOID', `retry ${i + 1} answered ${again.state}: ${again.why}`);
      assert.equal(again.state, L.orderBook.batchState(w.rid, k));
      assert.ok(!skipRow(L, rid, k), 'a skip row was written for a void k');
    }
  } finally { await w.close(); }
});
