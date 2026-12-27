// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN, THE FIXED ORDERS OF ITS PROOF ROUND AS ONE REPEATABLE CHECK (kanban #5949, the regression list docs/updown-regression-checks.md):
// the numbers are the measured ones of the protocol-42 devnet rounds of 12-19 (5dcab6d9: Up 50c against Down 50c, 100 shares each, matched
// in one batch, Up attested, settled; ad5668fa: an order that had expired 3.2 s before it reached the book, kanban #5946). The book is the
// seats' rule and the same for every game version: a play test that needs 45 minutes to show one of these lines is not the first check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookBatch, resolveBook, YES, NO } from '../src/order-book.js';

const FEE_BPS = 100;
// the limit sheet's order: 100 shares at 50c = 50,490 msat stake lock + 510 msat fee lock
const up = (extra = {}) => ({ id: '5edb7192', outcome: YES, price: 50000n, stakeMsat: 51000n, expiryMs: 0n, ...extra });
const down = (extra = {}) => ({ id: '6a7b904d', outcome: NO, price: 50000n, stakeMsat: 51000n, expiryMs: 0n, ...extra });
const NOW = 1797683473000n;

test('U1 Up 50c and Down 50c in one batch match whole: each side costs 50,490 msat and 510 msat fee, nothing rests, nothing comes back', () => {
  const b = bookBatch({ incoming: [up(), down()], nowMs: NOW, feeBps: FEE_BPS });
  assert.equal(b.price, 50000n);
  assert.equal(b.matchedMsat, 100980n);
  assert.deepEqual(b.fills.map((f) => [f.id, f.costMsat, f.feeMsat, f.payoutMsat, f.refundMsat]),
    [['5edb7192', 50490n, 510n, 100980n, 0n], ['6a7b904d', 50490n, 510n, 100980n, 0n]]);
  assert.deepEqual(b.resting, []);
  assert.deepEqual(b.returned, []);
});

test('U2 the winner takes both stakes: Up resolved pays the Up order 100,980 msat and the Down order 0; both fees (1,020 msat) fall due', () => {
  const b = bookBatch({ incoming: [up(), down()], nowMs: NOW, feeBps: FEE_BPS });
  const r = resolveBook({ fills: b.fills, outcome: YES });
  assert.equal(r.poolMsat, 100980n);
  assert.equal(r.feesMsat, 1020n);
  assert.deepEqual(r.rows.map((x) => [x.id, x.paidMsat]), [['5edb7192', 100980n], ['6a7b904d', 0n]]);
  const d = resolveBook({ fills: b.fills, outcome: NO });
  assert.deepEqual(d.rows.map((x) => [x.id, x.paidMsat]), [['5edb7192', 0n], ['6a7b904d', 100980n]]);
  // pool + fees is all the money the two players locked: nothing is made, nothing is lost
  assert.equal(r.poolMsat + r.feesMsat, 2n * 51000n);
});

test('U3 a VOID market gives each side its whole 51,000 msat back (cost and fee)', () => {
  const b = bookBatch({ incoming: [up(), down()], nowMs: NOW, feeBps: FEE_BPS });
  const v = resolveBook({ fills: b.fills, outcome: null });
  assert.equal(v.voided, true);
  assert.deepEqual(v.rows.map((x) => [x.id, x.paidMsat, x.feeMsat]), [['5edb7192', 51000n, 0n], ['6a7b904d', 51000n, 0n]]);
});

test('U4 prices that do not cross do not match: Up 50c + Down 49c (99c) fills nothing and both stand whole', () => {
  const b = bookBatch({ incoming: [up(), down({ price: 49000n })], nowMs: NOW, feeBps: FEE_BPS });
  assert.equal(b.price, null);
  assert.deepEqual(b.fills, []);
  assert.deepEqual(b.resting.map((o) => [o.id, o.stakeMsat]), [['5edb7192', 51000n], ['6a7b904d', 51000n]]);
});

test('U5 no counterparty: the order stands, and its cancel (or the window\'s end) returns the whole 51,000 msat - no fee on what never filled', () => {
  const alone = bookBatch({ incoming: [up()], nowMs: NOW, feeBps: FEE_BPS });
  assert.deepEqual(alone.fills, []);
  assert.deepEqual(alone.resting.map((o) => [o.id, o.stakeMsat]), [['5edb7192', 51000n]]);
  const back = bookBatch({ resting: alone.resting, cancels: ['5edb7192'], nowMs: NOW + 500n, feeBps: FEE_BPS });
  assert.deepEqual(back.returned, [{ id: '5edb7192', stakeMsat: 51000n, why: 'cancelled' }]);
  assert.deepEqual(back.resting, []);
  // nothing filled: nothing to resolve, nothing claimed
  assert.deepEqual(resolveBook({ fills: [], outcome: YES }), { rows: [], poolMsat: 0n, feesMsat: 0n, voided: false });
});

test('U6 an order whose expiry is at or before the batch time never reaches the book: returned whole as expired, the other side stands (the #5946 round)', () => {
  // round ad5668fa as certified: B (Down 60c, 100 sat) in the batch at ..592500, A (Up 60c, 100 sat, expiry ..589814) in the batch at ..593000
  const A = { id: '35d1195d', outcome: YES, price: 60000n, stakeMsat: 100000n, expiryMs: 1797678589814n };
  const B = { id: 'c79279c4', outcome: NO, price: 60000n, stakeMsat: 100000n, expiryMs: 1797678607432n };
  const b1 = bookBatch({ incoming: [B], nowMs: 1797678592500n, feeBps: FEE_BPS });
  assert.deepEqual(b1.resting.map((o) => o.id), ['c79279c4']);
  const b2 = bookBatch({ resting: b1.resting, incoming: [A], nowMs: 1797678593000n, feeBps: FEE_BPS });
  assert.deepEqual(b2.fills, []);
  assert.deepEqual(b2.returned, [{ id: '35d1195d', stakeMsat: 100000n, why: 'expired' }]);
  assert.deepEqual(b2.resting.map((o) => o.id), ['c79279c4']);
  // at its expiry to the millisecond it is out; one millisecond earlier it is in and the pair crosses (60c + 60c): Up clears at 40c
  assert.equal(bookBatch({ resting: b1.resting, incoming: [A], nowMs: A.expiryMs, feeBps: FEE_BPS }).fills.length, 0);
  const alive = bookBatch({ resting: b1.resting, incoming: [A], nowMs: A.expiryMs - 1n, feeBps: FEE_BPS });
  assert.equal(alive.price, 40000n);
  assert.equal(alive.fills.length, 2);
  // and an order with no expiry (the limit sheet's "at the close") is never returned as expired by a batch
  assert.deepEqual(bookBatch({ incoming: [up()], nowMs: NOW * 2n, feeBps: FEE_BPS }).returned, []);
});

test('U7 the resting side that expires later is returned whole at its own expiry: a pair that never shared a batch costs neither side anything', () => {
  const B = { id: 'c79279c4', outcome: NO, price: 60000n, stakeMsat: 100000n, expiryMs: 1797678607432n };
  const late = bookBatch({ resting: [B], nowMs: 1797678607500n, feeBps: FEE_BPS });
  assert.deepEqual(late.returned, [{ id: 'c79279c4', stakeMsat: 100000n, why: 'expired' }]);
  assert.deepEqual(late.resting, []);
});
