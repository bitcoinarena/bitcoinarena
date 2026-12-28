// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ORDER BOOK'S BATCH STATES (kanban #1150, the state machine audit of 2026-11-06, critical), each scenario of the ticket played as a leader seat (or a player
// with one) would:
//   A. A LATE LOWER k REORDERS FILLS AFTER "CANCELLED, UNFILLED": X rests, its cancel is certified in batch k3 and every seat says
//      "cancelled, unfilled"; then a leader posts batch k2 < k3 carrying a sell X buys. Before the fix every seat signed it, its
//      certificate went in before k3, and X filled after all.
//   B. ONE SIGNED SELL EXECUTED TWICE: A's sell fills in batch k4; a later batch carries the same signed sell again. Before the fix every
//      seat signed it, and the ledger set the sell again at its full size: A sold twice what it signed. A certificate of such a batch
//      (signed by five seats) was taken too.
//   C. A LATE BET: an order whose locks came after the market closed. Before the fix the honest leader of the batch whose cutoff follows
//      the close put it in that batch and it filled against the resting orders; and a back-dated batch, posted ten seconds after the
//      close (the outcome known), was signed by every seat.
// Each refusal is one seat's own, so A, B and C are asked of one book; A is also played over the doors of seven seats, and
// there a lock that comes after the close is kept, so that it can come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, cancelId, sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { oneBook, CLOSE } from './one-book-fixture.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-1150', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q${n}`, key: b32(0xa0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

// ONE SEAT, handed each batch as its leader signed it. `at(k)`: the seat's clock 100 ms after batch k's cutoff, when k is posted to it
function seat() {
  const s = oneBook(), at = (k) => { s.clock.ms = s.book.cutoffOf(k) + 100; };
  const k1 = s.kNow();
  const A = s.order(YES, 60), other = s.order(NO, 45), X = s.order(YES, 40);
  s.certify(k1, { orders: [A, other, X] });
  return { ...s, at, k1, A, X, posted: (k, set) => s.book.accept(s.rid, s.led(k, set).record) };
}

test('#1150 one seat, control: a batch at its cutoff with an order and a sell this seat holds is signed', () => {
  const s = seat(), k = s.k1 + 1, sell = s.sell(s.A, { sharesMsat: 1000, cents: 40, nonce: 1 }), late = s.order(YES, 30);
  assert.equal(s.ask('sell', sell).ok, true);
  s.at(k);
  const said = s.posted(k, { orders: [late], sells: [sell] });
  assert.equal(said.ok, true, said.why);
});

test('#1150 A, one seat: no batch below a certified one is signed, so an order cancelled unfilled stays unfilled', () => {
  const s = seat(), k3 = s.k1 + 2, cancel = s.cancel(s.X), sell = s.sell(s.A, { sharesMsat: 4000, cents: 40, nonce: 7 });
  assert.equal(s.ask('cancel', cancel).ok, true);
  assert.equal(s.ask('sell', sell).ok, true);
  s.certify(k3, { cancels: [cancel] });
  s.at(k3);
  const lower = s.posted(k3 - 1, { sells: [sell] });
  assert.equal(lower.ok, false);
  assert.match(lower.why, new RegExp(`holds batch ${k3} \\(certified\\): it signs no batch below one it holds`));
  const x = s.book.standing(s.rid, s.X.eid);
  assert.deepEqual([x.filled, x.cancelled], [false, true]);
});

test('#1150 B, one seat: a signed sell another batch carried is neither signed nor taken with a certificate', () => {
  const s = seat(), k4 = s.k1 + 1, sell = s.sell(s.A, { sharesMsat: 5000, cents: 40, nonce: 1 });
  assert.equal(s.ask('sell', sell).ok, true);
  s.certify(k4, { sells: [sell] });
  assert.equal(s.sharesOf(s.A)[NO], 5000n, 'setup: X bought what A sold');
  const J = s.order(YES, 75);
  s.at(k4 + 1);
  assert.match(s.posted(k4 + 1, { orders: [J], sells: [sell] }).why, /a signed sell is sold once|is in batch \d+ at this seat/);
  const taken = s.book.certify(s.rid, s.certificateOf(s.led(k4 + 1, { orders: [J], sells: [sell] })));
  assert.equal(taken.ok, false);
  assert.match(taken.why, new RegExp(`is in batch ${k4} at this seat \\(CERTIFIED\\): it is in one batch only`));
  assert.equal(s.sharesOf(s.A)[NO], 5000n);
});

test('#1150 C, one seat: an order locked after a batch\'s cutoff or after the close is in no batch, and no batch is signed past its limit', () => {
  const s = seat(), last = CLOSE / s.book.intervalMs;   // the batch whose cutoff follows the close
  s.clock.ms = CLOSE - 100;
  const inTime = s.order(NO, 45);
  s.clock.ms = CLOSE + 1;
  const late = s.order(NO, 45);
  assert.match(s.posted(last - 1, { orders: [late] }).why, /was tradable here only 1 ms after batch \d+'s cutoff/);
  s.at(last);
  assert.deepEqual(s.book.proposal(s.rid, last).orders, [inTime.id], 'its own proposal names the one locked before the close');
  assert.match(s.posted(last, { orders: [late] }).why, /only after the market closed: it never trades/);
  s.clock.ms = CLOSE + 10000;
  for (const lagMs of [null, 60000]) {   // no setting of a seat lifts the bound (ruling 16873, kanban #5844)
    s.book.lagMs = lagMs;
    assert.match(s.posted(last - 1, { orders: [inTime] }).why, /a batch is signed no later than \d+ ms after its cutoff/);
  }
});

test('#1150 seven seats, over their doors: a leader\'s batch below a certified one gets no signature, every seat holds the same book, and a lock after the close is kept', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c, extra = {}) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c), ...extra });
  // ONE HONEST BATCH: the next cutoff on the seats' clock, led by the round's seat k mod 7
  const batch = async () => {
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
    assert.equal(got.ok, true, got.why);
    return { ...got, k };
  };
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  // A SET FOR BATCH k BUILT AND SIGNED BY ITS LEADER SEAT ITSELF, outside lead(): what a leader seat can post to the others
  const crafted = (k, { orders = [], cancels = [], sells = [] }) => {
    const L = leaderOf(k);
    const ids = [...orders, ...cancels.map((c) => toHex(cancelId({ roundId: w.rid, entryId: fromHex(c.entry) }))),
      ...sells.map((s) => toHex(sellId({ roundId: w.rid, entryId: fromHex(s.entry), outcome: s.outcome, price: BigInt(s.price), sharesMsat: BigInt(s.sharesMsat), nonce: BigInt(s.nonce) })))];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    const record = { k: String(k), orders: [...orders].sort(), cancels, sells, leader: toHex(L.round.pubkey) };
    record.leaderSig = toHex(schnorr.sign(id, L.round.identity.secret));
    return { record, id };
  };
  // POSTED TO EVERY SEAT; with the threshold's signatures, its certificate to every seat
  const push = async (record) => {
    const answers = await Promise.all(w.nodes.map(async (d) => {
      const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) });
      return r.ok ? { ok: true, ...(await r.json()) } : { ok: false, why: `${r.status} ${(await r.text()).trim()}` };
    }));
    const sigs = answers.filter((a) => a.ok).map((a) => ({ seat: a.seat, signature: a.signature }));
    let certified = 0;
    if (sigs.length >= w.needed) {
      const took = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify({ record, sigs }) }).then((r) => r.ok)));
      certified = took.filter(Boolean).length;
    }
    return { signed: sigs.length, certified, refused: [...new Set(answers.filter((a) => !a.ok).map((a) => a.why.replace(/[0-9a-f]{16}/g, '<id>').replace(/\d+ ms/g, 'N ms').replace(/batch \d+/g, 'batch K')))] };
  };
  const standingOf = (e) => { const s = w.nodes[0].orderBook.standing(w.rid, e.eid); return `${s.filled ? 'filled' : 'unfilled'}${s.cancelled ? ', cancelled' : ''}${s.inPending ? ', waits' : ''}`; };
  const pos = (e) => w.nodes[0].orderBook.ledger(w.rid).positions.get(toHex(e.eid));
  const signSell = (e, sharesMsat, price, nonce) => ({ entry: toHex(e.eid), outcome: YES, price: String(price), sharesMsat: String(sharesMsat), nonce: String(nonce),
    signature: toHex(ed25519.sign(sellId({ roundId: w.rid, entryId: e.eid, outcome: YES, price: BigInt(price), sharesMsat: BigInt(sharesMsat), nonce: BigInt(nonce) }), e.session)) });
  const facts = {};
  try {
    // BATCH 1: A buys Up at 0.60 against B's Down at 0.45 - A fills, B's rest stands; X buys Up at 0.40 and rests, the one bid for Up
    const A = await order(0, YES, 60);
    await order(1, NO, 45);
    const X = await order(2, YES, 40);
    const b1 = await batch();
    assert.equal(b1.certified, true);

    // A. X CANCELLED, UNFILLED - THEN A LOWER BATCH
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(X.eid)}`, { method: 'POST', body: ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session) })));
    // one empty slot between batch 1 and the cancel's batch: the lower batch the leader posts later
    { const k = Math.floor(testNow() / B); while (testNow() < (k + 2) * B) await wait(5); }
    const b3 = await batch();
    assert.equal(b3.certified, true);
    assert.equal(b3.cancels, 1);
    const k2 = b3.k - 1;
    assert.ok(k2 > b1.k, 'no batch number between batch 1 and the cancel\'s batch');
    const xBefore = standingOf(X);
    // A's one sell at 0.40, never handed to the seats: the leader of k2 carries it (the player and that seat together)
    for (const d of w.nodes) d.orderBook.lagMs = 60000;          // the bound on k is not what this scenario looks at
    const attackA = crafted(k2, { sells: [signSell(A, 4000n, 40000n, 7n)] });
    const pushedA = await push(attackA.record);
    for (const d of w.nodes) d.orderBook.lagMs = null;
    facts.A = { k1: b1.k, k2, k3: b3.k, xBefore, lowerBatch: pushedA, xAfter: standingOf(X), xCost: String(pos(X).cost) };

    // EVERY SEAT HOLDS THE SAME BOOK
    const books = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/book?round=${rid}`).then((r) => r.json())));
    facts.booksAgree = books.every((b) => JSON.stringify(b.batches) === JSON.stringify(books[0].batches));
    console.log('  MEASURED #1150:', JSON.stringify(facts, null, 1));

    // A: the lower batch is signed by no seat; X stays cancelled, unfilled
    assert.equal(facts.A.xBefore, 'unfilled, cancelled');
    assert.equal(facts.A.lowerBatch.signed, 0, `a seat signed batch ${k2} below the certified ${b3.k}`);
    // since 2849ca423 (ruling #4432 (d), kanban #4261) a seat may refuse that batch first for its sell, which never reached it - signed by none either way
    assert.match(facts.A.lowerBatch.refused.join(' | '), /it signs no batch below one it holds|never reached this seat in time: it is signed only by seats that took it/);
    assert.equal(facts.A.xAfter, 'unfilled, cancelled', 'X filled after every seat said it was cancelled unfilled');
    assert.equal(facts.booksAgree, true, 'two seats hold the book differently');

    // C, AT THE LOCK DOORS: the entry is in before the close, its locks come ten seconds after it. Every seat keeps them, and the order is in no batch
    const Z = await order(3, NO, 45, { only: [] });
    const fee = { paymentImage: { kind: 'hash', bytes: sha256(Z.entry.feePreimage) }, amountMsat: Z.entry.feeMsat, claimPk: Z.fields.claimPk, refundPk: Z.fields.refundPk, expiration: Z.fields.expiration };
    skipTo(Number(w.c.entryCloseMs) + 10000);
    const kept = await Promise.all(w.nodes.map(async (d) => {
      const lock = (door, fields) => fetch(`${base(d)}/${door}?entry=${toHex(Z.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) }).then((r) => r.status);
      return [await lock('lock', Z.fields), await lock('fee-lock', fee)];
    }));
    assert.deepEqual(kept, w.nodes.map(() => [201, 201]), 'a seat turned away a lock it has to give back');
    const last = Math.floor(Number(w.c.entryCloseMs) / B) - 1;
    assert.equal((await push(crafted(last, { orders: [toHex(Z.eid)] }).record)).signed, 0, 'a seat signed a batch with an order locked after the close');
  } finally { await w.close(); }
});
