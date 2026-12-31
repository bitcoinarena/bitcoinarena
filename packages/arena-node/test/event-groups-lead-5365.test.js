// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5365 (from the #5255 review): BELOW VERSION 40 A SET'S CANCELS AND SELLS ARE HELD WHOLE BY THE THRESHOLD OF SEATS.
// Below 40 a seat signs only the cancels and sells it took itself (#4261). lead() counted each event's holders on its own: sell A held by
// L + 4 others and sell B by L + 4 others, needed = 5 of 7, only L and 2 seats held both - three signatures, the batch not certified and the
// book waiting. Now an event joins the set only while the threshold of seats still holds every event taken so far (most-held first), as an
// order does (#2103); the rest wait for a later batch. Harness of event-count-lead-5255.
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
import { sellId, cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const B = 500;
const cents = (c) => ({ price: BigInt(c) * 1000n });

async function market(keyBase, extra) {
  const UPDOWN = testAttestedGame({ name: `btc-updown-15m-5365c-${keyBase}`, outcomes: [...UP_DOWN_OUTCOMES] });
  const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, ...extra };
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const player = (n) => ({ ...LOSER, name: `ec5365-${keyBase}-${n}`, key: b32(keyBase + n), worldSecret: b32(0) });
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const sell = (E, nonce) => { const s = { entry: toHex(E.eid), outcome: YES, price: '90000', sharesMsat: '100', nonce: String(nonce) };
    const id = sellId({ roundId: w.rid, entryId: E.eid, outcome: YES, price: 90000n, sharesMsat: 100n, nonce: BigInt(nonce) });
    s.signature = toHex(ed25519.sign(id, E.session)); return { kind: 'sell', body: s, id: toHex(id) }; };
  const cancel = (E, key = E.session) => { const id = cancelId({ roundId: w.rid, entryId: E.eid });
    return { kind: 'cancel', body: { entry: toHex(E.eid), signature: toHex(ed25519.sign(id, key)) }, id: toHex(id) }; };
  const carried = (d, k) => { const c = d.orderBook.certificates(w.rid).find((x) => String(x.record.k) === String(k)); if (!c) return null;
    return [...c.record.cancels.map((x) => toHex(cancelId({ roundId: w.rid, entryId: Buffer.from(x.entry, 'hex') }))),
      ...c.record.sells.map((s) => toHex(sellId({ roundId: w.rid, entryId: Buffer.from(s.entry, 'hex'), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })))]; };
  // THE BATCH UNDER TEST: k is the next batch not led by a seat in `avoid`, L its leader; `setup(L, others)` hands events to seats before k's
  // cutoff and may return { rewrite: Map(seat -> proposal => proposal), repeat: [seat], own: proposal => proposal, drop: [[seat, door]] }: L reads
  // that seat's proposal rewritten, asks the seat twice, reads its own proposal rewritten, or what it sends to that door of the seat is lost
  const batch = async (setup, { avoid = [] } = {}) => {
    let k = Math.floor(testNow() / B) + 1;
    while (avoid.includes(leaderOf(k))) k++;
    const L = leaderOf(k), others = w.nodes.filter((d) => d !== L);
    const { rewrite = new Map(), repeat = [], own = null, drop = [] } = (await setup(L, others)) || {};
    assert.ok(testNow() < (k + 1) * B, 'the events were asked after the cutoff of the batch under test');
    const fetcher = L.orderBook.fetcher, peersFor = L.orderBook.peersFor;
    if (own) { const proposal = L.orderBook.proposal; L.orderBook.proposal = (...x) => own(proposal.apply(L.orderBook, x)); }
    L.orderBook.fetcher = async (u, o) => {
      if (drop.some(([d, door]) => u.startsWith(`${base(d)}${door}?`))) throw new Error('lost');
      const seat = [...rewrite.keys()].find((d) => u.startsWith(`${base(d)}/batch-proposal?`));
      const r = await fetcher(u, o);
      if (!seat || !r.ok) return r;
      return new Response(JSON.stringify(rewrite.get(seat)(await r.json())), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    L.orderBook.peersFor = (rid) => [...peersFor(rid), ...repeat.map(base)];
    try {
      while (testNow() < (k + 1) * B + 20) await wait(5);
      const a = await L.orderBook.lead(w.rid, k);
      console.log(`  BATCH ${k}:`, JSON.stringify({ ok: a.ok, certified: a.certified, heldBy: a.heldBy, cancels: a.cancels, sells: a.sells, why: a.why, refused: (a.refused || []).slice(0, 1) }));
      return { a, k, L, carried: carried(L, k) };
    } finally { L.orderBook.fetcher = fetcher; L.orderBook.peersFor = peersFor; delete L.orderBook.proposal; }
  };
  const take = (ev, seats) => { for (const d of seats) { const got = d.orderBook.ask(w.rid, ev.kind, ev.body); assert.ok(got.ok, `seat did not take the ${ev.kind}: ${got.why}`); }; };
  // a proposal handing over the signed ids only: the bodies of these events are left out
  const withoutBodies = (...evs) => (p) => ({ ...p, cancels: p.cancels.filter((c) => !evs.some((e) => e.kind === 'cancel' && e.body.entry === c.entry)),
    sells: p.sells.filter((s) => !evs.some((e) => e.kind === 'sell' && e.body.nonce === s.nonce && e.body.entry === s.entry)) });
  // P holds YES shares to sell; Q1..Q3 rest in the book to be cancelled
  const P = await order(1, YES, 60); await order(2, NO, 55);
  const Q = [await order(3, YES, 10), await order(4, YES, 11), await order(5, YES, 12)];
  const k0 = Math.floor(testNow() / B);
  while (testNow() < (k0 + 1) * B + 20) await wait(5);
  const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
  assert.equal(b0.certified, true, b0.why);
  assert.equal(b0.orderIds.length, 5);
  // a seat takes P's sell only once it holds the batch that gave P the shares; one whose certificate was lost on the way fetches it (kanban #8397)
  for (const by = Date.now() + 30000; w.nodes.some((d) => !carried(d, k0)); await wait(50)) {
    assert.ok(Date.now() < by, `batch ${k0}'s certificate did not reach all seats`);
    for (const d of w.nodes) if (!carried(d, k0)) await d.orderBook.sync(w.rid, { force: true });
  }
  return { w, base, batch, take, withoutBodies, sell, cancel, P, Q, leaderOf, carried };
}

const certifiedWith = (r, want, notWant = []) => {
  assert.equal(r.a.ok, true, r.a.why);
  assert.equal(r.a.certified, true, `not certified: ${JSON.stringify(r.a.refused || r.a.why)}`);
  for (const e of want) assert.ok(r.carried.includes(e.id), `the batch leaves out ${e.kind} ${e.id.slice(0, 16)}`);
  for (const e of notWant) assert.ok(!r.carried.includes(e.id), `the batch carries ${e.kind} ${e.id.slice(0, 16)}`);
};


test('kanban #5365, below version 40: two sells held by different seat groups are not carried together', { timeout: 300000 }, async (t) => {
  const m = await market(0xc0, {});
  const { w, take, sell, P, carried } = m;
  const waitCert = async (k) => {
    const by = testNow() + 5000;
    while (w.nodes.some((d) => !carried(d, k))) {
      assert.ok(testNow() < by, `batch ${k} certificate did not reach all seats`);
      await wait(5);
    }
  };
  // carry unbatched leftovers on every seat so they cannot tie with the next subtest's sells on holder count and win by id (kanban #5859)
  const drain = async (r, evs) => {
    await waitCert(r.k);
    const left = evs.filter((e) => !r.carried.includes(e.id));
    if (!left.length) return;
    const d = await m.batch(() => { for (const e of left) take(e, w.nodes); });
    certifiedWith(d, left);
    await waitCert(d.k);
  };
  try {
    await t.test('A held by L + o[0..3], B by L + o[2..5]: one of them is carried and the batch is certified', async () => {
      const A = sell(P, 1), Bs = sell(P, 2);
      const r = await m.batch((L, o) => { take(A, [L, ...o.slice(0, w.needed - 1)]); take(Bs, [L, ...o.slice(o.length - (w.needed - 1))]); });
      assert.equal(r.a.ok, true, r.a.why);
      assert.equal(r.a.certified, true, `not certified: heldBy ${r.a.heldBy}, ${JSON.stringify(r.a.refused)}`);
      assert.equal(r.carried.filter((id) => id === A.id || id === Bs.id).length, 1, 'the batch should carry exactly one of A and B');
      await drain(r, [A, Bs]);
    });
    await t.test('the same split plus sell C every seat holds: C and one of A, B are carried, certified', async () => {
      const A = sell(P, 3), Bs = sell(P, 4), C = sell(P, 5);
      const r = await m.batch((L, o) => { take(A, [L, ...o.slice(0, w.needed - 1)]); take(Bs, [L, ...o.slice(o.length - (w.needed - 1))]); take(C, [L, ...o]); });
      certifiedWith(r, [C]);
      assert.equal(r.carried.filter((id) => id === A.id || id === Bs.id).length, 1);
      await drain(r, [A, Bs, C]);
    });
    await t.test('two sells the same needed seats hold: both carried', async () => {
      const A = sell(P, 6), Bs = sell(P, 7);
      const r = await m.batch((L, o) => { take(A, [L, ...o.slice(0, w.needed - 1)]); take(Bs, [L, ...o.slice(0, w.needed - 1)]); });
      certifiedWith(r, [A, Bs]);
    });
  } finally { await m.w.close(); }
});
