// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BOOK MARKET OF SEVEN SEATS WHOSE BATCHES A TEST LEADS ONE AT A TIME (kanban #5255, #7418): who holds which cancel or sell, what a seat answers, what is lost.
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER } from './window-fixture.js';
import { holdClock, skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { sellId, cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { proposalDigest } from '../src/order-batch.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
// A lead has 2 * B and one ask's limit of real time, at most 7 * B: with these 14 s, where the 2 s of a B of 500 ran out on a slow machine (kanban #7750). The clock is
// held, so no test waits for them. The batch before last must stay younger than BATCH_LAPSE_MS (10 s): no larger B
export const B = 2000;
const ASK_MS = 10000;
const cents = (c) => ({ price: BigInt(c) * 1000n });

export async function market(keyBase, extra) {
  const UPDOWN = testAttestedGame({ name: `btc-updown-15m-5255c-${keyBase}`, outcomes: [...UP_DOWN_OUTCOMES] });
  const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, ...extra };
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  holdClock();   // no cutoff comes while a test still hands out what it wants there before it
  for (const d of w.nodes) Object.assign(d.orderBook, { intervalMs: B, fetchTimeoutMs: ASK_MS });
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const player = (n) => ({ ...LOSER, name: `ec5255-${keyBase}-${n}`, key: b32(keyBase + n), worldSecret: b32(0) });
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const sell = (E, nonce, shares = '100', outcome = YES) => { const s = { entry: toHex(E.eid), outcome, price: '90000', sharesMsat: shares, nonce: String(nonce) };
    const id = sellId({ roundId: w.rid, entryId: E.eid, outcome, price: 90000n, sharesMsat: BigInt(shares), nonce: BigInt(nonce) });
    s.signature = toHex(ed25519.sign(id, E.session)); return { kind: 'sell', body: s, id: toHex(id) }; };
  const cancel = (E, key = E.session) => { const id = cancelId({ roundId: w.rid, entryId: E.eid });
    return { kind: 'cancel', body: { entry: toHex(E.eid), signature: toHex(ed25519.sign(id, key)) }, id: toHex(id) }; };
  const carried = (d, k) => { const c = d.orderBook.certificates(w.rid).find((x) => String(x.record.k) === String(k)); if (!c) return null;
    return [...c.record.cancels.map((x) => toHex(cancelId({ roundId: w.rid, entryId: Buffer.from(x.entry, 'hex') }))),
      ...c.record.sells.map((s) => toHex(sellId({ roundId: w.rid, entryId: Buffer.from(s.entry, 'hex'), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })))]; };
  // THE BATCH UNDER TEST: k is the next batch not led by a seat in `avoid`, L its leader; `setup(L, others)` hands events to seats before k's
  // cutoff (k is its third argument) and may return { rewrite: Map(seat -> proposal => proposal), repeat: [seat], own: proposal => proposal, drop: [[seat, door]] }: L reads
  // that seat's proposal rewritten, asks the seat twice, reads its own proposal rewritten, or what it sends to that door of the seat is lost
  const batch = async (setup, { avoid = [] } = {}) => {
    let k = Math.floor(testNow() / B) + 1;
    while (avoid.includes(leaderOf(k))) k++;
    const L = leaderOf(k), others = w.nodes.filter((d) => d !== L);
    const { rewrite = new Map(), repeat = [], own = null, drop = [], after = () => {} } = (await setup(L, others, k)) || {};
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
      skipTo((k + 1) * B + 20);
      const a = await L.orderBook.lead(w.rid, k);
      console.log(`  BATCH ${k}:`, JSON.stringify({ ok: a.ok, certified: a.certified, heldBy: a.heldBy, cancels: a.cancels, sells: a.sells, why: a.why, refused: (a.refused || []).slice(0, 1) }));
      return { a, k, L, carried: carried(L, k) };
    } finally { L.orderBook.fetcher = fetcher; L.orderBook.peersFor = peersFor; delete L.orderBook.proposal; after(); }
  };
  const take = (ev, seats) => { for (const d of seats) assert.ok(d.orderBook.ask(w.rid, ev.kind, ev.body).ok, `seat did not take the ${ev.kind}`); };
  // the event as a seat holds it that took it before the door knew what its entry had offered (kanban #7418)
  const hold = (ev, seats) => { for (const d of seats) d.orderBook.db.prepare('INSERT OR IGNORE INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run(ev.id, Buffer.from(w.rid), ev.kind, ev.body.entry, JSON.stringify(ev.body), testNow()); };
  // what E holds of an outcome in d's certified book and has sold to nobody yet
  const unsold = (E, outcome = YES, d = w.nodes[0]) => { const p = d.orderBook.ledger(w.rid).positions.get(toHex(E.eid)); return p ? p.shares[outcome] - p.shares[1 - outcome] : 0n; };
  // a proposal of d naming `orders` and `events`, signed
  const resigned = (d, p, { orders = p.orders, events = p.events } = {}) => ({ ...p, orders, events, signature: toHex(schnorr.sign(proposalDigest(w.rid, p.k, orders, events), d.orderBook.round.identity.secret)) });
  // a proposal handing over the signed ids only: the bodies of these events are left out
  const withoutBodies = (...evs) => (p) => ({ ...p, cancels: p.cancels.filter((c) => !evs.some((e) => e.kind === 'cancel' && e.body.entry === c.entry)),
    sells: p.sells.filter((s) => !evs.some((e) => e.kind === 'sell' && e.body.nonce === s.nonce && e.body.entry === s.entry)) });
  // P holds YES shares to sell; Q1..Q3 rest in the book to be cancelled
  const P = await order(1, YES, 60); await order(2, NO, 55);
  const Q = [await order(3, YES, 10), await order(4, YES, 11), await order(5, YES, 12)];
  const k0 = Math.floor(testNow() / B);
  skipTo((k0 + 1) * B + 20);
  const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
  assert.equal(b0.certified, true, b0.why);
  assert.equal(b0.orderIds.length, 5);
  // a batch whose certificate stays at its leader: the others hold it signed until a later batch's lead decides it (`heard` lets them hear again)
  const undecided = async (setup) => {
    const lost = w.nodes.map((d) => [d.orderBook, d.orderBook.fetcher]);
    for (const [o, f] of lost) o.fetcher = async (u, x) => { if (/\/batch-(certificate|signature)\?/.test(u)) throw new Error('lost'); return f(u, x); };
    const r = await batch(setup), heard = () => { for (const [o, f] of lost) o.fetcher = f; };
    assert.equal(r.a.certified, true, r.a.why);
    for (const d of w.nodes) assert.equal(!!carried(d, r.k), d === r.L, 'setup: who holds the certificate');
    return { ...r, heard };
  };
  return { w, base, batch, undecided, order, carried, take, hold, unsold, resigned, withoutBodies, sell, cancel, P, Q, leaderOf };
}

export const certifiedWith = (r, want, notWant = []) => {
  assert.equal(r.a.ok, true, r.a.why);
  assert.equal(r.a.certified, true, `not certified: ${JSON.stringify(r.a.refused || r.a.why)}`);
  for (const e of want) assert.ok(r.carried.includes(e.id), `the batch leaves out ${e.kind} ${e.id.slice(0, 16)}`);
  for (const e of notWant) assert.ok(!r.carried.includes(e.id), `the batch carries ${e.kind} ${e.id.slice(0, 16)}`);
};
