// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r80-entry-1: A BARE VOID ASK RACED AHEAD OF THE LATE-SIGN ASK FREEZES THE BOOK. Batch k's set was signed by three of seven seats (its
// leader and two more: n - needed + 1, so k can never be void - #3384). The four seats that missed the set would sign it late on the next
// leader's ask carrying the record and the three signatures (#2103). But one round seat (a colluder, or the leader itself) posts its own
// bare void ask - no record, a valid seat signature - to those four the moment the next cutoff passes: each moves ABSENT -> DECLINED for
// good, and the next leader's record-carrying ask is then answered with a decline. Three sigs + nothing more = 3 < 5 to certify; four
// decliners < 5 to void: k is pending forever, every later batch refused, the market's settlement and every order's return wait.
// Safe behaviour: a decline can no longer void a set n - needed + 1 seats signed, so a DECLINED seat must still sign it late (or decline only
// on an ask that shows k can still be void): k is CERTIFIED at the next leader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, proposalsFor } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-r80e1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `r80e1-${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('r80-entry-1: one seat\'s bare void ask, sent first, keeps a three-signed batch from its late signatures and freezes the book', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const states = (k) => w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
  try {
    const R = await order(2, YES, 70);
    const S = await order(3, NO, 35);
    const kD = Math.floor(testNow() / B) + 1;
    await untilCutoff(kD);
    const L = leaderOf(kD);
    const ids = [toHex(R.eid), toHex(S.eid)].sort();
    const id = bookBatchId({ roundId: w.rid, k: BigInt(kD), orderIds: ids });
    const record = { k: String(kD), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, kD, ids) };
    const next = leaderOf(kD + 1);
    // the leader and two more seats sign (the set's POSTs to the other four were lost, or the leader withheld them); the colluder is one of
    // the two signers, never the next leader
    const two = w.nodes.filter((d) => d !== L && d !== next).slice(0, 2);
    const signedBy = [L, ...two];
    for (const d of signedBy) {
      const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) });
      assert.equal(r.status, 201, await r.text());
    }
    const colluder = two[0];
    const unsigned = w.nodes.filter((d) => !signedBy.includes(d));
    // at the next cutoff, before the next leader's ask: the colluder's own bare ask (no record, no sigs) to the four
    await untilCutoff(kD + 1);
    const bare = colluder.orderBook.voidAskFor(w.rid, kD, record);
    const racing = await Promise.all(unsigned.map(async (d) => {
      const r = await fetch(`${base(d)}/batch-void-ask?round=${rid}&k=${kD}`, { method: 'POST', body: JSON.stringify(bare) });
      return r.ok ? ((await r.json()).declined ? 'declined' : 'answered') : `${r.status}`;
    }));
    const after = await next.orderBook.lead(w.rid, kD + 1);
    const later = await (async () => { await untilCutoff(kD + 2); const n2 = leaderOf(kD + 2); return n2.orderBook.lead(w.rid, kD + 2); })();
    const facts = { kD, racing, decided: (after.decided || []).map((d) => [Number(d.k), d.state]), why: after.why || null,
      laterWhy: later.why || null, laterCertified: !!later.certified, statesKD: states(kD) };
    console.log('  MEASURED r80-entry-1:', JSON.stringify(facts));
    // safe: three seats signed kD, so it can never be void; the four sign it late and it is CERTIFIED everywhere
    assert.ok(!facts.statesKD.includes('SIGNED') && !facts.statesKD.includes('DECLINED') && !facts.statesKD.includes('ABSENT'),
      `batch ${kD} is pending for good: ${facts.statesKD.join(',')} (${facts.why})`);
    assert.deepEqual(facts.decided, [[kD, 'CERTIFIED']]);
  } finally { await w.close(); }
});

// kanban #4123, spec ruling #4356 (comment 12642): the ruling's other cases
async function splitWorld(tag) {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const who = (n) => ({ ...LOSER, name: `r80e1${tag}-${n}`, key: b32(0xd0 + n + (tag === 'b' ? 8 : 0)), worldSecret: b32(0) });
  const order = (n, outcome, c) => lockAndPlay(w, who(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const R = await order(2, YES, 70);
  const S = await order(3, NO, 35);
  const kD = Math.floor(testNow() / B) + 1;
  await untilCutoff(kD);
  const L = leaderOf(kD), next = leaderOf(kD + 1);
  const ids = [toHex(R.eid), toHex(S.eid)].sort();
  const id = bookBatchId({ roundId: w.rid, k: BigInt(kD), orderIds: ids });
  const record = { k: String(kD), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, kD, ids) };
  const two = w.nodes.filter((d) => d !== L && d !== next).slice(0, 2);
  const signedBy = [L, ...two];
  for (const d of signedBy) {
    const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) });
    assert.equal(r.status, 201, await r.text());
  }
  return { w, rid, base, leaderOf, untilCutoff, kD, L, next, two, signedBy, unsigned: w.nodes.filter((d) => !signedBy.includes(d)), record, id, ids };
}

test('r80-entry-1 (#4356 4): a signer that also withholds its signature: the record and two signatures still make the absent four sign - 6 of 7', { timeout: 170000 }, async () => {
  const { w, leaderOf, untilCutoff, kD, two } = await splitWorld('a');
  try {
    const colluder = two[0];
    // the colluder answers no void ask and lists nothing pending: only the leader's and the honest signer's signatures travel
    colluder.orderBook.voidAsk = () => ({ ok: false, status: 409, why: 'withheld' });
    const proposal = colluder.orderBook.proposal.bind(colluder.orderBook);
    colluder.orderBook.proposal = (...a) => ({ ...proposal(...a), pending: [] });
    await untilCutoff(kD + 1);
    const after = await leaderOf(kD + 1).orderBook.lead(w.rid, kD + 1);
    const states = w.nodes.map((d) => d.orderBook.batchState(w.rid, kD));
    console.log('  MEASURED #4356-4:', JSON.stringify({ decided: (after.decided || []).map((d) => [Number(d.k), d.state]), why: after.why || null, states }));
    assert.deepEqual((after.decided || []).map((d) => [Number(d.k), d.state]), [[kD, 'CERTIFIED']], after.why);
  } finally { await w.close(); }
});

test('r80-entry-1 (#4356 2): a 3 signed / 4 declined batch lapses after 10 s, the next batch is certified without its orders, and a later certificate of it wins', { timeout: 170000 }, async () => {
  const { w, rid, base, leaderOf, untilCutoff, kD, unsigned, record, id, ids } = await splitWorld('b');
  try {
    // the four declined k (the state the bare ask left before the fix)
    for (const d of unsigned) d.round.db.prepare('INSERT OR IGNORE INTO market_batch_declines (round_id, k) VALUES (?, ?)').run(Buffer.from(w.rid), kD);
    await untilCutoff(kD + 1);
    const before = await leaderOf(kD + 1).orderBook.lead(w.rid, kD + 1);
    assert.equal(before.ok, false, 'k does not lapse before 10 s');
    // kanban #5213, rulings 15957 / 15989: kD is kD+1's k-1, signed by three and pending - kD+1 is SKIPPED, not refused
    assert.equal(before.state, 'SKIPPED', `batch ${kD + 1} with ${kD} pending: ${before.why}`);
    assert.match(String(before.why), /^k-1 pending: .*still undecided/);
    // 10 s past k's cutoff: a third order, and the next leader's batch
    skipTo((kD + 1) * B + 10000 + 50);
    const T = await lockAndPlay(w, { ...LOSER, name: 'r80e1b-t', key: b32(0xef), worldSecret: b32(0) }, { noMarks: true, pick: YES, order: cents(60) });
    const kN = Math.floor(testNow() / B) + 1;
    await untilCutoff(kN);
    const led = await leaderOf(kN).orderBook.lead(w.rid, kN);
    const statesN = w.nodes.map((d) => d.orderBook.batchState(w.rid, kN));
    const heldN = w.nodes[0].round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), kN);
    const ordersN = heldN ? JSON.parse(heldN.record).orders : [];
    console.log('  MEASURED #4356-2:', JSON.stringify({ kD, kN, decided: (led.decided || []).map((d) => [Number(d.k), d.state]), why: led.why || null, statesN, ordersN: ordersN.map((x) => x.slice(0, 8)) }));
    assert.ok(statesN.filter((x) => x === 'CERTIFIED').length >= 5, `batch ${kN} after the lapse is not certified: ${statesN.join(',')} (${led.why})`);
    assert.ok(!ordersN.some((o) => ids.includes(o)), 'an order of the lapsed batch is matched again in a later batch');
    assert.ok(ordersN.includes(toHex(T.eid)), 'the new order is in the next batch');
    assert.deepEqual(w.nodes[0].orderBook.pending(w.rid, { lapsedOut: true }), [], 'a lapsed batch still holds the settlement');
    // k's certificate appears later (five seats' signatures, two of them faulty): certified from then on, everywhere, its fills standing
    const sigs = w.nodes.slice(0, 5).map((d) => ({ seat: toHex(d.round.pubkey), signature: toHex(schnorr.sign(id, d.round.identity.secret)) }));
    for (const d of w.nodes) await fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify({ record, sigs }) });
    const statesK = w.nodes.map((d) => d.orderBook.batchState(w.rid, kD));
    console.log('  MEASURED #4356-2 late certificate:', JSON.stringify({ statesK }));
    assert.ok(statesK.every((x) => x === 'CERTIFIED'), `the late certificate of k does not win over the lapse: ${statesK.join(',')}`);
  } finally { await w.close(); }
});
