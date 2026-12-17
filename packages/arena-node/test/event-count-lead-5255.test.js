// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5255, review findings 1 and 3: THE LEADER COUNTS A CANCEL'S OR SELL'S NAMES AS THE SIGNERS DO.
// lead() carries a cancel or sell only when enough proposals name it. From version 40 the signers count the distinct seats whose signed report
// names its id (#reportsShown); the leader counted the bodies it could process. Five reports named sell A and only two handed over its body,
// so the leader left A out and refused its own set: five names make A one the batch must carry. Below version 40 a repeated response from one
// seat, or a cancel body that does not verify, counted as one more holder. The leader carried an event too few seats held and the set missed
// the threshold. Harness of lone-sell-lead-5255.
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
  const UPDOWN = testAttestedGame({ name: `btc-updown-15m-5255c-${keyBase}`, outcomes: [...UP_DOWN_OUTCOMES] });
  const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, ...extra };
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const player = (n) => ({ ...LOSER, name: `ec5255-${keyBase}-${n}`, key: b32(keyBase + n), worldSecret: b32(0) });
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
  const take = (ev, seats) => { for (const d of seats) assert.ok(d.orderBook.ask(w.rid, ev.kind, ev.body).ok, `seat did not take the ${ev.kind}`); };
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
  return { w, base, batch, take, withoutBodies, sell, cancel, P, Q, leaderOf };
}

const certifiedWith = (r, want, notWant = []) => {
  assert.equal(r.a.ok, true, r.a.why);
  assert.equal(r.a.certified, true, `not certified: ${JSON.stringify(r.a.refused || r.a.why)}`);
  for (const e of want) assert.ok(r.carried.includes(e.id), `the batch leaves out ${e.kind} ${e.id.slice(0, 16)}`);
  for (const e of notWant) assert.ok(!r.carried.includes(e.id), `the batch carries ${e.kind} ${e.id.slice(0, 16)}`);
};

test('kanban #5255 finding 1, version 40: the leader counts the names in the signed reports, once per seat, not the bodies it processed', { timeout: 300000 }, async (t) => {
  const m = await market(0x80, { protocolVersion: 40, marketKind: 'book' });
  const { take, withoutBodies, sell, cancel, P, Q } = m;
  try {
    await t.test('five reports name sell A and two hand over its body, seven name B and four hand over its body: both carried', async () => {
      const A = sell(P, 1), Bs = sell(P, 2);
      const r = await m.batch((L, o) => {
        take(A, [L, ...o.slice(0, 4)]); take(Bs, [L, ...o]);
        // A: L and o[0] hand over its body; o[1..3] name it only. B: L, o[3..5] hand over its body; o[0..2] name it only
        return { rewrite: new Map([[o[0], withoutBodies(Bs)], [o[1], withoutBodies(A, Bs)], [o[2], withoutBodies(A, Bs)], [o[3], withoutBodies(A)]]) };
      });
      certifiedWith(r, [A, Bs]);
    });
    await t.test('exactly three name a cancel, one hands over its body: carried', async () => {
      const C = cancel(Q[0]);
      const r = await m.batch((L, o) => { take(C, [L, o[0], o[1]]); return { rewrite: new Map([[o[0], withoutBodies(C)], [o[1], withoutBodies(C)]]) }; });
      certifiedWith(r, [C]);
    });
    await t.test('exactly two name a sell: not carried, and the batch is certified', async () => {
      const S = sell(P, 3), all = sell(P, 13);
      const r = await m.batch((L, o) => { take(S, [o[0], o[1]]); take(all, [L, ...o]); });
      certifiedWith(r, [all], [S]);
    });
    await t.test('two seats name a sell, one of them answers twice: still two, not carried', async () => {
      const S = sell(P, 4), all = sell(P, 14);
      const r = await m.batch((L, o) => { take(S, [L, o[0]]); take(all, [L, ...o]); return { repeat: [o[0]] }; });
      certifiedWith(r, [all], [S]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 finding 3, below version 40: a seat counts once, and only with a copy that verifies', { timeout: 300000 }, async (t) => {
  const m = await market(0x90, {});
  const { w, take, sell, cancel, P, Q } = m;
  try {
    await t.test('needed - 1 holders of a sell: not carried; needed holders of a cancel: carried', async () => {
      const S = sell(P, 1), C = cancel(Q[0]);
      const r = await m.batch((L, o) => { take(S, [L, ...o.slice(0, w.needed - 2)]); take(C, [L, ...o.slice(0, w.needed - 1)]); });
      certifiedWith(r, [C], [S]);
    });
    await t.test('needed - 1 holders of a sell, one of them answers twice: not carried', async () => {
      const S = sell(P, 2), all = sell(P, 12);
      const r = await m.batch((L, o) => { take(S, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]); return { repeat: [o[0]] }; });
      certifiedWith(r, [all], [S]);
    });
    await t.test('needed - 1 holders of a cancel, and one more seat hands over a copy its order\'s key did not sign: not carried', async () => {
      const C = cancel(Q[1]), forged = cancel(Q[1], ed25519.utils.randomSecretKey()), all = sell(P, 13);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]);
        return { rewrite: new Map([[o[w.needed - 2], (p) => ({ ...p, cancels: [...p.cancels, forged.body] })]]) };
      });
      certifiedWith(r, [all], [C]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 re-review, below version 40: a cancel whose signature is not a hex string is not one more verified copy', { timeout: 300000 }, async (t) => {
  const m = await market(0xa0, {});
  const { w, take, sell, cancel, P, Q } = m;
  const unread = (C) => ({ ...C.body, signature: [C.body.signature] });   // String() of it is the valid signature
  try {
    await t.test('needed seats hand over a valid copy after the leader\'s own copy with signature [hex]: carried', async () => {
      const C = cancel(Q[0]), all = sell(P, 11);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed)]); take(all, [L, ...o]);
        return { own: (p) => ({ ...p, cancels: [unread(C), ...p.cancels] }) };
      });
      certifiedWith(r, [C, all]);
    });
    await t.test('needed - 1 seats hold a cancel, and one more seat hands over a copy with signature [hex]: not carried', async () => {
      const C = cancel(Q[1]), all = sell(P, 12);
      const r = await m.batch((L, o) => {
        take(C, [L, ...o.slice(0, w.needed - 2)]); take(all, [L, ...o]);
        return { rewrite: new Map([[o[w.needed - 2], (p) => ({ ...p, cancels: [...p.cancels, unread(C)] })]]) };
      });
      certifiedWith(r, [all], [C]);
    });
  } finally { await m.w.close(); }
});

test('kanban #5255 re-review, version 40: a lapsed batch\'s cancel the threshold of reports name is carried, even when fewer hand over its body', { timeout: 300000 }, async () => {
  const m = await market(0xb0, { protocolVersion: 40, marketKind: 'book' });
  const { w, take, withoutBodies, sell, cancel, P, Q } = m;
  try {
    // batch j carries cancel C but reaches one other seat only: two signatures, never certified
    const C = cancel(Q[0]);
    let signers = [];
    const j = await m.batch((L, o) => { take(C, [L, ...o]); signers = [L, o[0]]; return { drop: o.slice(1).map((d) => [d, '/batch']) }; });
    assert.ok(j.a.certified !== true && j.carried === null, 'batch j was certified');
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, j.k) === 'SIGNED'), 'batch j is not signed by its two');
    skipTo((j.k + 1) * B + 10000 + 50);
    // the five that did not sign j name C unbatched; four proposals hand over its body (the leader's own and three others). Two of them never
    // get the void ask: three declines are too few to void j, so past BATCH_LAPSE_MS it lapses
    const all = sell(P, 21);
    const r = await m.batch((L, o) => {
      take(all, [L, ...o]);
      const free = o.filter((d) => !signers.includes(d)), keep = free.slice(0, 3);
      return { rewrite: new Map(o.filter((d) => !keep.includes(d)).map((d) => [d, withoutBodies(C)])), drop: free.slice(0, 2).map((d) => [d, '/batch-void-ask']) };
    }, { avoid: signers });
    assert.ok(r.a.decided.some((d) => Number(d.k) === j.k && d.state === 'LAPSED'), `batch ${j.k} did not lapse: ${JSON.stringify(r.a.decided)}`);
    certifiedWith(r, [C, all]);
  } finally { await m.w.close(); }
});
