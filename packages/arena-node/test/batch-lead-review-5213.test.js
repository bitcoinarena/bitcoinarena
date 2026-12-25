// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213, the review of the spec ruling 15989 build (w3v3) and spec ruling 16071:
//  finding 1: deciding k-1 does not push k's own signing past its maxLag - k-1's certificate travels on its own (one lane per seat) and a pending
//    k-1 is asked for again only when its void ask still fits after that;
//  finding 2: past k-1's maxLag only a fresh answer of its leader keeps k-1 open - not an old `leading` left by a re-ask that went unanswered;
//  finding 4: a lead(k) retried after k was certified here answers k as it is, not SKIPPED;
//  16071 1: #4080 stays the one exception to A(ii) - a late k under a higher batch only SIGNED here, holding nothing of k, for a k its leader did
//    not skip;
//  16071 2 (it replaces 15989 B): the last slot with an older order unbatched books nothing, and every lock comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { wait } from './window-fixture.js';
import { skipBy, skipTo, testNow } from './test-clock.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { world } from './batch-skip-fixture.js';
import { proposalsFor } from './lock-round-fixture.js';

// a set of batch k led and signed by seat L, carrying every seat's proposal of its orders as lead() does (RULED #5533 (a): a late signer needs them)
const setOf = (w, k, L, orders, extra = {}) => {
  const ids = orders.map((o) => toHex(o.eid)).sort();
  const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
  return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, k, ids), ...extra };
};
const skipRow = (d, rid, k) => d.round.db.prepare('SELECT 1 FROM market_batch_skips WHERE round_id = ? AND k = ?').get(rid, k);

// Finding 1: k-1's leader handed its set to two seats and stopped - 3 of 7 signed it. Every seat answers k's leader, one of them slowly (650 ms a
// proposal, 400 ms a void ask or a certificate). k's leader asked the answering seats once more for k-1 (+650 ms), then the void ask (+400 ms),
// then waited for k-1's certificate to reach the slow seat (+400 ms): ~2130 ms after cutoff(k), past k's 2000 ms maxLag - its own check refused
// k, and in the last slot the fresh order never traded.
test('#5213 (w3v3 finding 1): k-1 signed by 3 of 7 and one slow seat: deciding k-1 leaves k time to certify the fresh order', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, at, order, received, states, certifiedWith } = await world({ B: 500 });
  try {
    const O1 = await order(1, YES, 52000n);
    skipBy(2 * B);
    const O2 = await order(2, NO, 50000n);
    // k-1 is the first batch whose cutoff is after O2 at every seat; no seat was asked a proposal of k-1, so none holds O2 reported for it
    const k = Math.floor(received(O2) / B) + 1;
    assert.ok(received(O1) < k * B, 'setup: O1 before cutoff(k-1) at every seat');
    const Lp = leaderOf(k - 1), Lk = leaderOf(k);
    const [s1, s2, slow] = w.nodes.filter((d) => d !== Lp && d !== Lk);
    // k-1's set {O1}, signed after its cutoff by its leader and two seats
    await at(k * B + 10);
    const prev = setOf(w, k - 1, Lp, [O1]);
    for (const d of [Lp, s1, s2]) { const a = d.orderBook.accept(w.rid, prev); assert.equal(a.ok, true, `setup: seat ${w.nodes.indexOf(d)} signs k-1: ${a.why}`); }
    assert.equal(states(k - 1).filter((x) => x === 'SIGNED').length, 3, 'setup: 3 of 7 hold k-1 signed');
    assert.ok(testNow() < (k + 1) * B, 'setup: k-1 handed out before cutoff(k)');
    const orig = Lk.orderBook.fetcher;
    Lk.orderBook.fetcher = async (u, o) => { if (String(u).includes(`:${slow.port}/`)) await wait(String(u).includes('/batch-proposal') ? 650 : 400); return orig(u, o); };
    await at((k + 1) * B + 30);
    const got = await Lk.orderBook.lead(w.rid, k);
    console.log('  MEASURED #5213 finding 1:', JSON.stringify({ ok: got.ok, why: got.why, timings: got.timings, endedMs: testNow() - (k + 1) * B, decided: got.decided }));
    assert.ok(states(k - 1).filter((x) => x === 'CERTIFIED').length >= 5, `k-1 is not decided: ${states(k - 1).join(',')}`);
    certifiedWith(got, k, [toHex(O2.eid)]);
  } finally { await w.close(); }
});

// Finding 2: the 710 ms case of batch-skip-final-5213 (k-1's leader unreachable, every ask to it failing after 710 ms), and k's leader's proposal
// answers reach k+1's leader 710 ms after k's leader gave them. k+1's leader read k's leader `leading` twice (both sampled while k was still
// collecting), and its third ask went unanswered inside its budget - the old `leading` stayed and k+1 skipped, ~800 ms after k had ended.
test('#5213 (w3v3 finding 2): k\'s answers reach k+1\'s leader 710 ms late as well: at most one SKIPPED, and k+1 books', { timeout: 170000 }, async () => {
  const { w, B, leaderOf, at, order, received, ordersOf, states } = await world({ B: 500 });
  try {
    const O = await order(1, YES, 52000n);
    const k = Math.floor(received(O) / B) + 2;
    const down = leaderOf(k - 1);
    for (const d of w.nodes.filter((x) => x !== down)) {
      const orig = d.orderBook.fetcher;
      d.orderBook.fetcher = async (u, o) => { if (!String(u).includes(`:${down.port}/`)) return orig(u, o); await wait(710); throw new Error('unreachable'); };
    }
    const Lk = leaderOf(k), L1 = leaderOf(k + 1), o1 = L1.orderBook.fetcher;
    L1.orderBook.fetcher = async (u, o) => { const r = await o1(u, o); if (String(u).includes(`:${Lk.port}/batch-proposal`)) await wait(710); return r; };
    const led = [], ends = [];
    for (let j = k; j < k + 3; j++) {
      await at((j + 1) * B + 30);
      led.push(leaderOf(j).orderBook.lead(w.rid, j).catch((e) => ({ ok: false, why: e.message })).then((g) => { ends[j - k] = testNow() - (j + 1) * B; return g; }));
    }
    const got = await Promise.all(led);
    const outcomes = got.map((g, i) => `${k + i}:${g.state || (g.ok ? (g.certified ? 'CERTIFIED' : g.empty ? 'EMPTY' : 'UNCERTIFIED') : 'REFUSED')}@+${ends[i]}${g.why ? ` (${g.why.slice(0, 120)})` : ''}`);
    console.log('  MEASURED #5213 finding 2:', JSON.stringify(outcomes));
    assert.ok(got.filter((g) => g.state === 'SKIPPED').length <= 1, `more than one batch skipped: ${outcomes.join(' | ')}`);
    // rulings 16093, 16094: every lead ends before its limit - maxLag, and the same seat's next turn (committee size x interval)
    const limitMs = Math.min(leaderOf(k).orderBook.maxLagMs, w.nodes.length * B);
    assert.ok(ends.every((e) => e < limitMs), `a lead ended past its limit ${limitMs} ms: ${outcomes.join(' | ')}`);
    assert.ok(got[1].ok && got[1].certified, `k+1 did not book: ${outcomes.join(' | ')}`);
    assert.deepEqual(ordersOf(k + 1), [toHex(O.eid)]);
    assert.ok(states(k + 1).filter((x) => x === 'CERTIFIED').length >= 5);
  } finally { await w.close(); }
});

// Finding 4: k certified here; lead(k) retried at once with k-1's leader failing fast found k-1 "may still come" (inside its maxLag), wrote no skip
// (k is held here) and answered SKIPPED anyway.
test('#5213 (w3v3 finding 4): lead(k) retried after k is certified, k-1\'s leader unreachable: it answers k CERTIFIED and writes no skip', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, untilCutoff, order, received, states, certifiedWith } = await world();
  try {
    const O = await order(1, YES, 52000n);
    const k = Math.floor(received(O) / B) + 1;
    await untilCutoff(k);
    const L = leaderOf(k);
    certifiedWith(await L.orderBook.lead(w.rid, k), k, [toHex(O.eid)]);
    const down = leaderOf(k - 1), orig = L.orderBook.fetcher;
    L.orderBook.fetcher = async (u, o) => { if (String(u).includes(`:${down.port}/`)) throw new Error('unreachable'); return orig(u, o); };
    assert.ok(testNow() - k * B < L.orderBook.maxLagMs, 'setup: still inside k-1\'s maxLag');
    const again = await L.orderBook.lead(w.rid, k);
    console.log('  MEASURED #5213 finding 4:', JSON.stringify({ ok: again.ok, state: again.state, why: again.why }));
    assert.equal(again.state, 'CERTIFIED', `the retry answered ${again.state}: ${again.why}`);
    assert.equal(again.state, L.orderBook.batchState(w.rid, k));
    assert.equal(again.ok, true);
    assert.deepEqual(again.orderIds, [toHex(O.eid)]);
    assert.ok(Number.isFinite(again.timings.certifiedMs) && again.cancels === 0 && again.sells === 0, 'the outcome lacks what the order tick logs');
    assert.ok(!skipRow(L, rid, k), 'a skip row was written for a certified k');
    assert.ok(states(k).filter((x) => x === 'CERTIFIED').length >= 5);
  } finally { await w.close(); }
});

// Ruling 16071 1 (i) and (ii): the #4080 split of sm1-market-5 - seats signed k+1 while k was ABSENT there. A late k (its set and its leader's
// signature on a void ask) is signed by a seat holding k+1 only SIGNED with nothing of k in it (#4080 kept), and refused by one whose k+1 holds an
// order of k, or that holds k+1 certified.
test('#5213 (16071 1): #4080 signs k late under a higher batch only SIGNED holding nothing of k; refused when it holds an order of k or is certified', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, untilCutoff, order, received } = await world();
  try {
    const R = await order(0, YES, 52000n);
    const S = await order(1, NO, 50000n);
    const k = Math.floor(Math.max(received(R), received(S)) / B) + 1;
    const Lk = leaderOf(k), L1 = leaderOf(k + 1);
    const [X, Y, P, Q, Z] = w.nodes.filter((d) => d !== Lk && d !== L1);
    await untilCutoff(k + 1);
    const recK = setOf(w, k, Lk, [R]), recA = setOf(w, k + 1, L1, [R, S]), recB = setOf(w, k + 1, L1, [S]);
    const signers = [L1, X, Y, P, Q];
    for (const d of signers) { const a = d.orderBook.accept(w.rid, recB); assert.equal(a.ok, true, `setup: seat ${w.nodes.indexOf(d)} signs k+1 {S}: ${a.why}`); }
    { const a = Z.orderBook.accept(w.rid, recA); assert.equal(a.ok, true, `setup: Z signs k+1 {R, S}: ${a.why}`); }
    const sigs = signers.map((d) => ({ seat: toHex(d.round.pubkey), signature: d.round.db.prepare('SELECT own_sig FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k + 1).own_sig }));
    { const c = X.orderBook.certify(w.rid, { record: recB, sigs }); assert.equal(c.ok, true, `setup: X holds k+1 certified: ${c.why}`); }
    const ask = { ...Lk.orderBook.voidAskFor(w.rid, k, recK), record: recK, sigs: [] };
    // (ii) an order of k is in k+1 at Z
    { const a = Z.orderBook.accept(w.rid, recK, { late: true }); assert.equal(a.ok, false, 'Z signed k late though k+1 holds its order'); assert.match(String(a.why), /is in batch/); }
    // (i) k+1 is certified at X
    { const a = X.orderBook.accept(w.rid, recK, { late: true }); assert.equal(a.ok, false, 'X signed k late under a certified k+1'); assert.match(String(a.why), /certified/); }
    for (const d of [Z, X]) { const a = await d.orderBook.voidAsk(w.rid, k, ask); assert.ok(!a.signed, `seat ${w.nodes.indexOf(d)} answered the void ask with a signature of k`); }
    // #4080: Y holds k+1 only SIGNED, and nothing of k is in it - it signs k late
    { const a = await Y.orderBook.voidAsk(w.rid, k, ask); assert.ok(a.ok && a.signed, `Y did not sign k late (#4080): ${a.why}`); }
    assert.equal(Y.orderBook.batchState(w.rid, k), 'SIGNED');
  } finally { await w.close(); }
});

// Ruling 16071 1 (iii): #4080 never applies to a k its own leader skipped. The leader holds k+1 only SIGNED with nothing of k in it, so (i) and (ii)
// hold; its skip alone refuses the late k - with the skip row gone, the same seat signs the same set late.
test('#5213 (16071 1 iii): #4080 never signs late a k its leader skipped; the same late set signs at that seat once the skip is gone', { timeout: 170000 }, async () => {
  const { w, B, rid, leaderOf, order, received, firstReceived, forge, skippedEverywhere } = await world({ B: 8000 });
  try {
    const R = await order(0, YES, 52000n);
    // T goes out just after a boundary, so every seat takes it within one interval - 8000 ms: a busy machine needed 1.5 s to reach the last one
    skipTo((Math.floor(testNow() / B) + 3) * B + 20);
    const T = await order(1, NO, 50000n);
    const k = Math.floor(firstReceived(T) / B) - 1;   // cutoff(k) = (k + 1) * B <= T < cutoff(k + 1)
    assert.ok(received(R) < (k + 1) * B && received(T) < (k + 2) * B, 'setup: R before cutoff(k), T after it and before cutoff(k+1)');
    forge(leaderOf(k - 1), k - 1);
    const L = leaderOf(k), L1 = leaderOf(k + 1);
    skippedEverywhere(await L.orderBook.lead(w.rid, k), k);
    // the skipped lead asked L's own proposal of k, which reported R: a k+1 without R would be refused at L for leaving it out (#1330), so the
    // report is removed - only the skip can refuse the late set below
    L.round.db.prepare('DELETE FROM market_reported WHERE round_id = ? AND k = ?').run(rid, k);
    skipTo((k + 2) * B + 20);   // past cutoff(k+1)
    const recK = setOf(w, k, L, [R]), recB = setOf(w, k + 1, L1, [T]);
    { const a = L.orderBook.accept(w.rid, recB); assert.equal(a.ok, true, `setup: k's leader signs k+1 {T}: ${a.why}`); }
    { const a = L.orderBook.accept(w.rid, recK, { late: true }); assert.equal(a.ok, false, 'the leader signed late the k it skipped'); assert.match(String(a.why), /skipped batch/); }
    L.round.db.prepare('DELETE FROM market_batch_skips WHERE round_id = ? AND k = ?').run(rid, k);
    const ask = { ...leaderOf(k + 2).orderBook.voidAskFor(w.rid, k, recK), record: recK, sigs: [] };
    { const a = await L.orderBook.voidAsk(w.rid, k, ask); assert.ok(a.ok && a.signed, `without its skip the seat does not sign k late (#4080): ${a.why}`); }
  } finally { await w.close(); }
});

// Ruling 16071 2: the last slot with k-1 pending holds back every order from before cutoff(k-1) (rule D). With such an order still unbatched, the
// sign guard refuses the slot's set at the seats that reported it - its leader first - and the slot books nothing; both orders' locks come back as
// any unfilled order's (the return door reads standing(): in the book, unfilled, in no undecided batch).
test('#5213 (16071 2): the last slot, k-1 pending and an older order unbatched: it books nothing, and every lock comes back', { timeout: 170000 }, async () => {
  const interval = (close) => { for (let b = 8000; b < 9000; b++) if (close % b >= 0.45 * b && close % b <= 0.6 * b) return b; return 8000; };
  const { w, B, leaderOf, order, firstReceived, received, forge, states } = await world({ interval });
  try {
    const close = Number(w.c.entryCloseMs), last = Math.floor(close / B);
    assert.ok(close - last * B >= 0.4 * B, `setup: the last slot's own interval is too short (${close - last * B} ms of ${B})`);
    const O1 = await order(1, YES, 52000n);
    assert.ok(received(O1) < last * B, 'setup: O1 before cutoff(k-1)');
    forge(leaderOf(last - 1), last - 1);
    skipTo(last * B + 20);
    const O2 = await order(2, NO, 50000n);
    assert.ok(firstReceived(O2) >= last * B && received(O2) < close, 'setup: O2 after cutoff(k-1) and before the close at every seat');
    skipTo((last + 1) * B + 30);
    const got = await leaderOf(last).orderBook.lead(w.rid, last);
    console.log('  MEASURED #5213 16071 2:', JSON.stringify({ ok: got.ok, certified: got.certified, state: got.state, why: got.why }));
    assert.ok(!(got.ok && got.certified), 'the last slot booked an order with an older one held back');
    assert.notEqual(got.state, 'SKIPPED', 'the last slot skipped');
    assert.deepEqual(states(last), Array(7).fill('ABSENT'), 'a seat holds something of the last slot');
    for (const o of [O1, O2]) for (const d of w.nodes) {
      const r = d.round.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?').get(toHex(o.eid));
      assert.ok(!r || r.batch === null, `seat ${w.nodes.indexOf(d)} holds an order in batch ${r && r.batch}`);
    }
    if (testNow() < close + B) skipTo(close + B);
    for (const o of [O1, O2]) for (const d of w.nodes) {
      const s = d.orderBook.standing(w.rid, o.eid);
      assert.deepEqual({ book: s.book, filled: s.filled, inPending: s.inPending }, { book: true, filled: false, inPending: false }, `seat ${w.nodes.indexOf(d)} does not hand the lock back`);
    }
  } finally { await w.close(); }
});
