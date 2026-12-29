// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RULED #4361 (b), comment 12661: THE LEADER SHOWS ITS WORK. A batch record carries the signed proposals of every seat that answered; a seat refuses an
// omission only for an order the threshold of those proposals names tradable, a record whose proposals do not verify, and a record that drops
// its own in-time proposal. (order-locks.test.js measures the accepted omission: an order verified at 3 of 7 seats leaves the market moving.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { holdClock, releaseClock, skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, cancelId, sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { proposalDigest, SIG_SETS_PER_K } from '../src/order-batch.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';   // the version-40 market below locks as before the named claims
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-4361', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `o${n}`, key: b32(0xb0 + n), worldSecret: b32(0) });

test('#4361 a record carrying the proposals: a forged one, an omission the threshold named, a seat\'s own proposal dropped - seven seats', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  // the next batch past its cutoff: every seat's signed proposal, and its leader
  const next = async () => {
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const proposals = await Promise.all(w.nodes.map(async (d) => (await fetch(`${base(d)}/batch-proposal?round=${rid}&k=${k}`)).json()));
    return { k, proposals, L: w.nodes.find((d) => d.orderBook.leads(w.rid, k)) };
  };
  const post = async ({ k, L }, orders, reports) => {
    const record = { k: String(k), orders, cancels: [], sells: [], leader: toHex(L.round.pubkey), reports: reports.map((p) => ({ seat: p.seat, orders: p.orders, signature: p.signature })) };
    record.leaderSig = toHex(schnorr.sign(bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: orders }), L.round.identity.secret));
    return Promise.all(w.nodes.map(async (d) => { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) }); return { seat: toHex(d.round.pubkey), ok: r.ok, why: r.ok ? '' : (await r.text()).trim() }; }));
  };
  try {
    const A = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: { price: 60000n } });
    const Bo = await lockAndPlay(w, player(1), { noMarks: true, pick: NO, order: { price: 45000n } });
    const both = [toHex(A.eid), toHex(Bo.eid)].sort();
    // 1. A FORGED PROPOSAL: one carried answer's signature changed - every seat refuses the record
    const b1 = await next();
    const forged = b1.proposals.map((p, i) => (i === 3 ? { ...p, signature: p.signature.slice(0, -1) + (p.signature.at(-1) === '0' ? '1' : '0') } : p));
    const a1 = await post(b1, both, forged);
    // 2. AN OMISSION THE THRESHOLD NAMED: B's order, named by all seven proposals, left out - every seat that reported it refuses
    const b2 = await next();
    const a2 = await post(b2, [toHex(A.eid)], b2.proposals);
    // 3. A SEAT'S OWN PROPOSAL DROPPED: both orders, six proposals carried - the dropped seat refuses, the six sign
    const b3 = await next();
    const dropped = b3.proposals[5];
    const a3 = await post(b3, both, b3.proposals.filter((p) => p !== dropped));
    const named = (a) => a.filter((x) => !x.ok).map((x) => x.why.replace(/[0-9a-f]{16,}/g, '<id>').slice(0, 110));
    console.log('  MEASURED #4361:', JSON.stringify({ forged: { signed: a1.filter((x) => x.ok).length, why: named(a1)[0] },
      omitted: { signed: a2.filter((x) => x.ok).length, why: named(a2)[0] }, dropped: { signed: a3.filter((x) => x.ok).length, why: named(a3) } }));
    assert.equal(b1.proposals.length, 7);
    assert.equal(a1.filter((x) => x.ok).length, 0, 'a record carrying a forged proposal was signed');
    assert.ok(a1.every((x) => /proposal in batch \d+ does not verify/.test(x.why)));
    assert.ok(a2.filter((x) => x.ok).length < w.needed, 'an omission the threshold of the carried proposals named reached the threshold');
    assert.ok(a2.filter((x) => !x.ok).every((x) => /leaves out order [0-9a-f]{16} this seat reported/.test(x.why)), JSON.stringify(named(a2)));
    const droppedAnswer = a3.find((x) => x.seat === dropped.seat);
    assert.equal(droppedAnswer.ok, false, 'the seat whose in-time proposal the record dropped signed it');
    assert.match(droppedAnswer.why, /leaves out this seat's proposal/);
    assert.equal(a3.filter((x) => x.ok).length, 6, 'the six seats whose proposals it carries sign it');
  } finally { await w.close(); }
});

// ONE BAD ITEM FROM ONE SEAT, OR ONE ODD ORDER, IS LEFT OUT - THE BATCH GOES ON (version 40; kanban #6363, #7140, #7418, #6417)
test('one bad item from one seat or one odd order is left out and the batches go on - seven seats, version 40', { timeout: 175000 }, async () => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ port, n: 7, stakeMsat: 10_000n, round: { ...ROUND, protocolVersion: 40, marketKind: 'book' }, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const rid = toHex(w.rid), base = (d) => `http://127.0.0.1:${d.port}`;
  const X = w.nodes[3];   // the one seat that answers badly; it leads none of the batches below
  let players = 10;
  const order = (pick, cents) => lockAndPlay(w, player(++players), { noMarks: true, pick, order: { price: BigInt(cents) * 1000n } });
  const crossing = async () => [await order(YES, 70), await order(NO, 35)];
  // `place` before the cutoff of a later batch honest seats lead (and led before); `bad(answer, k)`: what X's proposal is turned into on the way
  const batch = async (place = async () => {}, bad = null) => {
    let k = Math.floor(testNow() / B) + 60;
    while (X.orderBook.leads(w.rid, k) || X.orderBook.leads(w.rid, k - 1)) k++;   // as with a seat down, its own turn skips the next
    holdClock();   // k's cutoff does not come while the orders are placed, however slow the machine (kanban #7792)
    try { await place(); } finally { releaseClock(); }
    skipTo((k + 1) * B + 20); await wait(5);
    const L = w.nodes.find((d) => d.orderBook.leads(w.rid, k)), fetcher = L.orderBook.fetcher;
    if (bad) L.orderBook.fetcher = async (u, o) => {
      const r = await fetcher(u, o);
      if (!u.startsWith(`${base(X)}/batch-proposal?`) || !r.ok) return r;
      return new Response(JSON.stringify(bad(await r.json(), k)), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      const got = await L.orderBook.lead(w.rid, k);
      await wait(50);
      const carried = L.orderBook.reportsOf(w.rid, k).map((p) => p.seat);
      return { k, L, certified: got.certified === true, orders: (got.orderIds || []).length, sells: got.sells, cancels: got.cancels, carried, why: got.why || (got.refused || [])[0] || null };
    } finally { L.orderBook.fetcher = fetcher; }
  };
  const signAs = (p, k) => ({ ...p, signature: toHex(schnorr.sign(proposalDigest(w.rid, k, p.orders, p.events), X.round.identity.secret)) });
  const sellBody = (e, sharesMsat, nonce) => ({ entry: toHex(e.eid), outcome: YES, price: '95000', sharesMsat: String(sharesMsat), nonce: String(nonce),
    signature: toHex(ed25519.sign(sellId({ roundId: w.rid, entryId: e.eid, outcome: YES, price: 95000n, sharesMsat, nonce }), e.session)) });
  const toAll = (path, body) => Promise.all(w.nodes.map(async (d) => (await fetch(`${base(d)}${path}`, { method: 'POST', body })).status));
  const sell = (e, shares, nonce) => toAll(`/sell?round=${rid}`, JSON.stringify(sellBody(e, shares, nonce)));
  const cancel = (e) => toAll(`/cancel?entry=${toHex(e.eid)}`, ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session));
  try {
    let X1, waiting;
    const control = await batch(async () => { [X1] = await crossing(); waiting = await order(YES, 10); });
    assert.equal(control.certified, true, `control: ${control.why}`);
    const xSeat = toHex(X.round.pubkey);
    assert.ok(control.carried.includes(xSeat), 'control: an honest proposal of that seat is carried');

    // #6363: an answer whose signature does not verify is no answer
    const junk = await batch(crossing, (p) => ({ ...p, signature: '11'.repeat(64) }));
    assert.deepEqual([junk.certified, junk.orders, junk.carried.includes(xSeat)], [true, 2, false], `a junk signature: ${junk.why}`);
    // #7140: a cancel only that seat names waits; the order it would take out stays, the new orders trade
    const alone = { entry: toHex(waiting.eid), signature: toHex(ed25519.sign(cancelId({ roundId: w.rid, entryId: waiting.eid }), waiting.session)) };
    const named = await batch(crossing, (p, k) => signAs({ ...p, cancels: [alone], events: [toHex(cancelId({ roundId: w.rid, entryId: waiting.eid }))] }, k));
    assert.deepEqual([named.certified, named.orders, named.cancels], [true, 2, 0], `a cancel named by one seat alone: ${named.why}`);

    // #7418: a sell that stands is carried; a second sell of the same shares is refused at the door (ruling 21027) and the batches go on
    const shares = w.nodes[0].orderBook.ledger(w.rid).positions.get(toHex(X1.eid)).shares[YES];
    assert.ok(shares > 0n, 'the first buyer holds shares');
    const one = await batch(async () => { assert.ok((await sell(X1, shares, 1n)).every((s) => s < 300)); await crossing(); });
    assert.deepEqual([one.certified, one.sells], [true, 1], `the honest sell: ${one.why}`);
    let second;
    const two = await batch(async () => { second = await sell(X1, shares, 2n); await crossing(); });
    assert.ok(second.every((s) => s === 409), `the door refuses the second sell: ${second}`);
    assert.deepEqual([two.certified, two.orders, two.sells], [true, 2, 0], `after a sell the book refuses: ${two.why}`);
    // and a sell followed by the cancel of its entry, before one cutoff: the cancel is carried, the sell is not
    let X2;
    assert.equal((await batch(async () => { [X2] = await crossing(); })).certified, true);
    const both = await batch(async () => { await sell(X2, 1000n, 3n); await cancel(X2); await crossing(); });
    assert.deepEqual([both.certified, both.cancels, both.sells], [true, 1, 0], `a sell and its cancel: ${both.why}`);
    assert.equal((await batch(crossing)).certified, true, 'and the batch after it');

    // #6417: a field of another type is refused at the door, nothing of it is kept or served; a whole number is still taken
    const wrapped = sellBody(X1, 1000n, 7n);
    for (const body of [{ ...wrapped, nonce: [['7']] }, { ...wrapped, price: ['95000'] }, { ...wrapped, sharesMsat: ['1000'] }]) {
      assert.deepEqual([...new Set(await toAll(`/sell?round=${rid}`, JSON.stringify(body)))], [400], JSON.stringify(body));
    }
    assert.notEqual(w.nodes[0].orderBook.ask(w.rid, 'sell', { ...wrapped, price: 95000, sharesMsat: 1000, nonce: 7 }).status, 400, 'whole numbers are still a sell');
    const k = Math.floor(testNow() / B);
    assert.equal((await fetch(`${base(w.nodes[0])}/batch-proposal?round=${rid}&k=${k}`)).status, 200);

    // #6457: a set kept for its signatures needs one beside the leader's, and two sets of one batch are kept at most
    const F = w.nodes[0];
    let far = k + 100;
    while (F.orderBook.leads(w.rid, far)) far++;
    const leader = w.nodes.find((d) => d.orderBook.leads(w.rid, far)), other = w.nodes.find((d) => d !== leader && d !== F);
    const set = (n) => {
      const orders = [n.toString(16).padStart(64, '0')], id = bookBatchId({ roundId: w.rid, k: BigInt(far), orderIds: orders });
      const record = { k: String(far), orders, cancels: [], sells: [], leader: toHex(leader.round.pubkey), leaderSig: toHex(schnorr.sign(id, leader.round.identity.secret)) };
      const sig = (d) => ({ seat: toHex(d.round.pubkey), signature: toHex(schnorr.sign(id, d.round.identity.secret)) });
      return { record, byLeader: { record, sigs: [sig(leader)] }, byOther: { record, sigs: [sig(other)] } };
    };
    assert.equal(F.orderBook.takeSignature(w.rid, set(1).byLeader).status, 403, 'the leader\'s signature alone opens nothing');
    for (let n = 1; n <= SIG_SETS_PER_K; n++) assert.equal(F.orderBook.takeSignature(w.rid, set(n).byOther).held, 2, `set ${n} is kept`);
    assert.equal(F.orderBook.takeSignature(w.rid, set(SIG_SETS_PER_K + 1).byOther).status, 429, 'no further set of that batch');
    assert.equal(F.orderBook.takeSignature(w.rid, set(1).byOther).held, 2, 'a kept set is still added to');
  } finally { await w.close(); }
});
