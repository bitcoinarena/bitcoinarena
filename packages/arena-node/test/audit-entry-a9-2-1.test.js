// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit entry a9 r2 #1 (kanban #3948): GAP IN #3854 - A PLAIN PICK ENTERED LOCKLESS BEFORE THE BOOK FORMED AND BACKED LATER TURNS A
// TRADED BOOK INTO A POOL. At protocol 35..37 "a backed plain pick makes the round a pool, whatever orders were certified" (order-batch.js
// #poolFirst, read live from stakeSeen). The entry door refuses a plain pick once a certified batch holds an order, but the lock doors
// (POST /lock, /fee-lock) do not: a pick entered while the market had no certified order, with no lock, and backed only seconds before the
// close flipped every seat's round from book to pool - every filled order 'no entry', the book's winners never paid.
// RULED (spec 0A.7b.4c, comment 11997, protocol 38 = KIND_BY_CERTIFICATE_VERSION): a round is a book iff a certified batch holding an order
// exists, for good; a seat does not sign a batch holding an order while it holds a backed plain pick of the round ("pool: plain pick <id>");
// a pick backed after the first certified order batch is wrongType and comes back whole. Rounds of 35..37 settle as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { POOL_FIRST_VERSION, KIND_BY_CERTIFICATE_VERSION } from '../../arena-protocol/src/constants.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-a92', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `a92-${n}`, key: b32(0x70 + n), worldSecret: b32(0) });
const took = (p) => p.then((e) => ({ ok: 'taken', e }), (e) => ({ ok: String(e.message).slice(0, 110) }));
const B = 500;
const base = (d) => `http://127.0.0.1:${d.port}`;

/** The pick's stake and fee locks handed to seat d (the fields the fixture locked at the federation). */
async function handLocks(w, d, who, pick) {
  const s = await fetch(`${base(d)}/lock?entry=${toHex(pick.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(pick.fields)) });
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(pick.entry.feePreimage) }, amountMsat: pick.entry.feeMsat, claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: pick.fields.expiration };
  const f = await fetch(`${base(d)}/fee-lock?entry=${toHex(pick.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) });
  return `${s.status}/${f.status}`;
}

/** Batch k led by its leader once its cutoff has passed: 'certified', 'signed', 'empty' or the refusal. `by`: the next k that seat leads. */
async function leadNext(w, by = null) {
  let k = Math.floor(testNow() / B);
  if (by !== null) while (!w.nodes[by].orderBook.leads(w.rid, k)) k += 1;
  while (testNow() < (k + 1) * B + 20) await wait(5);
  const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
  for (const d of w.nodes) await d.orderBook.sync(w.rid, { force: true }).catch(() => null);
  return got.ok ? (got.empty ? 'empty' : got.certified ? 'certified' : `signed: ${(got.refused || []).join(' | ').slice(0, 120)}`) : String(got.why).slice(0, 120);
}

const standingOf = (w, e) => w.nodes.map((d) => { const s = d.orderBook.standing(w.rid, e.eid); return s.wrongType ? 'wrong type' : s.pool ? 'pool: no entry' : s.filled ? 'filled' : s.book ? 'unfilled' : 'entry of the pool'; });
const back = (d, w, e, kind) => fetch(`${base(d)}/forfeit?round=${toHex(w.rid)}&entry=${toHex(e.eid)}${kind === 'fee' ? '&lock=fee' : ''}`)
  .then(async (r) => (r.status === 200 ? 'signed back' : `${r.status} ${(await r.text()).trim().slice(0, 80)}`));

async function round(protocolVersion, body) {
  const w = await lockRound({ n: 3, stakeMsat: 10_000n, round: { ...ROUND, protocolVersion }, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  const facts = {};
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    for (const d of w.nodes) d.orderBook.intervalMs = B;
    await body(w, facts);
  } finally { await w.close(); }
  return facts;
}

/** The audit's case: the attacker's lockless pick before the book, a traded certified batch, the pick's locks handed after it at every seat. */
const lateLocks = (protocolVersion) => round(protocolVersion, async (w, facts) => {
  const pick = await lockAndPlay(w, player(1), { noMarks: true, pick: NO, only: [] });
  const buyer = await lockAndPlay(w, player(2), { noMarks: true, pick: YES, order: { price: 60_000n } });
  const seller = await lockAndPlay(w, player(3), { noMarks: true, pick: NO, order: { price: 45_000n } });
  facts.batch = await leadNext(w);
  facts.isBookBefore = w.nodes.map((d) => d.orderBook.isBook(w.rid));
  facts.buyerBefore = standingOf(w, buyer);
  facts.freshPickAtDoor = (await took(lockAndPlay(w, player(4), { noMarks: true, pick: YES }))).ok;
  facts.lateLocks = [];
  for (const d of w.nodes) facts.lateLocks.push(await handLocks(w, d, player(1), pick));
  facts.pickSeenAfter = w.nodes.map((d) => !!d.round.stakeSeen(pick.eid));
  facts.isBookAfter = w.nodes.map((d) => d.orderBook.isBook(w.rid));
  facts.kindPending = w.nodes.map((d) => d.orderBook.kindPending(w.rid).length);
  facts.buyerAfter = standingOf(w, buyer);
  facts.sellerAfter = standingOf(w, seller);
  facts.pick = standingOf(w, pick);
  facts.pickBack = [await back(w.nodes[0], w, pick, 'stake'), await back(w.nodes[0], w, pick, 'fee')];
});

test('a9 entry r2 #1 (#3948): at protocol 38 a plain pick backed after the book formed does not turn the book into a pool; it is wrongType and comes back whole', { timeout: 170000 }, async () => {
  const facts = await lateLocks(KIND_BY_CERTIFICATE_VERSION);
  console.log('  FACTS audit entry a9 r2-1 v38:', JSON.stringify(facts));
  assert.equal(facts.batch, 'certified');
  assert.deepEqual(facts.isBookBefore, [true, true, true]);
  assert.deepEqual(facts.buyerBefore, ['filled', 'filled', 'filled']);
  assert.notEqual(facts.freshPickAtDoor, 'taken', 'the door refuses a plain pick in a book');
  assert.deepEqual(facts.isBookAfter, [true, true, true],
    `a plain pick entered before the book and backed after it turned the traded book into a pool: buyer ${JSON.stringify(facts.buyerAfter)}, locks ${JSON.stringify(facts.lateLocks)}, seen ${JSON.stringify(facts.pickSeenAfter)}`);
  assert.deepEqual(facts.kindPending, [0, 0, 0]);
  assert.deepEqual(facts.buyerAfter, ['filled', 'filled', 'filled'], 'the filled order is no longer filled');
  assert.deepEqual(facts.sellerAfter, ['filled', 'filled', 'filled']);
  assert.deepEqual(facts.pick, ['wrong type', 'wrong type', 'wrong type'], 'the late-backed pick takes no part in the book');
  assert.deepEqual(facts.pickBack, ['signed back', 'signed back'], 'its stake and fee locks come back whole');
});

test('a9 entry r2 #1 (#3948): a round of protocol 35 settles as before (pool first read live: the late locks make it a pool)', { timeout: 170000 }, async () => {
  const facts = await lateLocks(POOL_FIRST_VERSION);
  console.log('  FACTS audit entry a9 r2-1 v35:', JSON.stringify(facts));
  assert.equal(facts.batch, 'certified');
  assert.deepEqual(facts.isBookBefore, [true, true, true]);
  assert.deepEqual(facts.isBookAfter, [false, false, false]);
  assert.deepEqual(facts.buyerAfter, ['pool: no entry', 'pool: no entry', 'pool: no entry']);
});

test('#3948: at protocol 38 a pick backed before any order keeps the round a pool - no order batch is signed, the orders are no fills', { timeout: 170000 }, async () => {
  const facts = await round(KIND_BY_CERTIFICATE_VERSION, async (w, f) => {
    const honest = await lockAndPlay(w, player(1), { noMarks: true, pick: YES });
    const loser = await lockAndPlay(w, player(2), { noMarks: true, pick: NO });
    // the #3854 case: a crossing pair of orders (and the loser's late minimum order among them) against the backed picks
    const buyer = await lockAndPlay(w, player(3), { noMarks: true, pick: YES, order: { price: 60_000n } });
    const seller = await lockAndPlay(w, player(5), { noMarks: true, pick: NO, order: { price: 45_000n } });
    f.batch = await leadNext(w);
    f.again = await leadNext(w);
    f.isBook = w.nodes.map((d) => d.orderBook.isBook(w.rid));
    f.certifiedOrder = w.nodes.map((d) => d.orderBook.holdsCertifiedOrder(w.rid));
    f.kindPending = w.nodes.map((d) => d.orderBook.kindPending(w.rid).length);
    f.honest = standingOf(w, honest);
    f.buyer = standingOf(w, buyer);
    f.seller = standingOf(w, seller);
    f.losersPickBack = await back(w.nodes[0], w, loser, 'stake');
    f.pickEid = toHex(honest.eid);
  });
  console.log('  FACTS #3948 pick before the book:', JSON.stringify(facts));
  assert.match(facts.batch, /^pool: plain pick [0-9a-f]{64}$/, 'the leader signs no batch holding an order while it holds a backed plain pick');
  assert.match(facts.again, /^pool: plain pick /);
  assert.deepEqual(facts.certifiedOrder, [false, false, false]);
  assert.deepEqual(facts.isBook, [false, false, false]);
  assert.deepEqual(facts.kindPending, [0, 0, 0]);
  assert.deepEqual(facts.honest, ['entry of the pool', 'entry of the pool', 'entry of the pool']);
  assert.deepEqual(facts.buyer, ['unfilled', 'unfilled', 'unfilled'], 'no order is filled: they come back by their expiry path');
  assert.deepEqual(facts.seller, ['unfilled', 'unfilled', 'unfilled']);
  assert.notEqual(facts.losersPickBack, 'signed back', 'the loser\'s pick is not refunded');
});

test('#3948: at protocol 38 a pick backed at 2 of 3 seats when a batch closes: that batch is not certified, and once the lock reaches the third the next cutoff agrees (pool)', { timeout: 170000 }, async () => {
  const facts = await round(KIND_BY_CERTIFICATE_VERSION, async (w, f) => {
    // THE SPLIT VIEW HELD (kanban #3919): since #3305 a seat hands a pool pick's locks on to the round's other seats a moment later (entry-relay.js
    // lockTaken, through verifier.peersOf) - the third seat often held the pick before the cutoff and the split this test measures never formed.
    // Seats 0 and 1 hand nothing to seat 2 until the test gives it the locks itself (locksToThird).
    const third = `http://127.0.0.1:${w.nodes[2].port}`, kept = [0, 1].map((i) => w.nodes[i].verifier.peersOf);
    for (const i of [0, 1]) { const was = kept[i]; w.nodes[i].verifier.peersOf = (r) => was.call(w.nodes[i].verifier, r).filter((u) => !String(u).startsWith(third)); }
    const pick = await lockAndPlay(w, player(1), { noMarks: true, pick: NO, only: [0, 1] });
    const buyer = await lockAndPlay(w, player(3), { noMarks: true, pick: YES, order: { price: 60_000n } });
    await lockAndPlay(w, player(5), { noMarks: true, pick: NO, order: { price: 45_000n } });
    // the seat without the pick's lock leads and signs a set holding the orders - the two that verified it do not sign it
    f.first = await leadNext(w, 2);
    f.pendingAtThird = w.nodes[2].orderBook.kindPending(w.rid).length;
    f.certifiedAfterFirst = w.nodes.map((d) => d.orderBook.holdsCertifiedOrder(w.rid));
    for (const i of [0, 1]) w.nodes[i].verifier.peersOf = kept[i];
    f.locksToThird = await handLocks(w, w.nodes[2], player(1), pick);
    f.later = [];
    for (let i = 0; i < 8 && (f.later.length < 3 || w.nodes.some((d) => d.orderBook.kindPending(w.rid).length)); i++) f.later.push(await leadNext(w));
    f.isBook = w.nodes.map((d) => d.orderBook.isBook(w.rid));
    f.certifiedOrder = w.nodes.map((d) => d.orderBook.holdsCertifiedOrder(w.rid));
    f.kindPending = w.nodes.map((d) => d.orderBook.kindPending(w.rid).length);
    f.pick = standingOf(w, pick);
    f.buyer = standingOf(w, buyer);
    f.thirdSees = !!w.nodes[2].round.stakeSeen(pick.eid);
  });
  console.log('  FACTS #3948 split view:', JSON.stringify(facts));
  assert.match(facts.first, /^signed: pool: plain pick [0-9a-f]{64} \| pool: plain pick /, 'the two seats holding the backed pick refuse the set by name');
  assert.equal(facts.pendingAtThird, 1, 'its signer holds it pending');
  assert.deepEqual(facts.certifiedAfterFirst, [false, false, false], 'a batch with an order is not certified while 2 of 3 seats hold a backed pick');
  assert.equal(facts.locksToThird, '201/201');
  assert.ok(facts.later.every((x) => x !== 'certified'), `no later batch is certified: ${JSON.stringify(facts.later)}`);
  assert.deepEqual(facts.certifiedOrder, [false, false, false]);
  assert.deepEqual(facts.isBook, [false, false, false]);
  assert.deepEqual(facts.kindPending, [0, 0, 0], 'the round is not hung: every seat has decided it is a pool');
  assert.deepEqual(facts.pick, ['entry of the pool', 'entry of the pool', 'entry of the pool']);
  assert.deepEqual(facts.buyer, ['unfilled', 'unfilled', 'unfilled']);
});
