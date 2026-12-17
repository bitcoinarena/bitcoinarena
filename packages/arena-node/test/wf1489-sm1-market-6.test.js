// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 state machine audit (markets, SM-1 BATCH), fix does not hold for #4080: TWO OVERLAPPING LEADS THAT CARRY THE SAME ORDERS
// STILL FREEZE THE BOOK. In the #4080 split neither leader sees the other's set (no seat has signed k when k+1's leader collects its
// proposals), so every order tradable before k's cutoff is unbatched at every seat and goes into BOTH sets. The #4080 late path then
// refuses k at the three k+1 signers ("order ... is in batch k+1 at this seat", #signGuard's orderAt check) - they decline: 4 signatures,
// 3 declines for k; k+1 3 signatures, 4 declines. Neither reaches needed 5, no later leader moves past k: the book and the settlement
// wait for good with all seven seats up. Same path as sm1-market-5, the only change: both sets hold the orders both leaders saw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-sm1m6', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `sm1m6${n}`, key: b32(0xe0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 sm1 market 6: two overlapping leads (k and k+1) holding the same orders split the seats; both batches must still be decided', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const setOf = (k, L, ids) => {
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
  };
  const post = async (d, rec, path = `/batch?round=${rid}`, body = JSON.stringify(rec)) => { const r = await fetch(`${base(d)}${path}`, { method: 'POST', body }); return `${r.status} ${(await r.text()).slice(0, 90)}`; };
  try {
    const R = await order(0, YES, 70);
    const S = await order(1, NO, 35);
    const k = Math.floor(testNow() / B) + 1;
    const Lk = leaderOf(k), L1 = leaderOf(k + 1);
    const others = w.nodes.filter((d) => d !== Lk && d !== L1);
    const firstK = [Lk, ...others.slice(0, 3)];     // got k's set first
    const firstK1 = [L1, ...others.slice(3)];        // got k+1's set first
    // k's leader collected its proposals (one slow peer: 1 s) and hands k out late; k+1's leader started at its own cutoff meanwhile,
    // saw no pending k anywhere (nobody had signed it), and hands k+1 out at the same moment
    await untilCutoff(k + 1);
    const both = [toHex(R.eid), toHex(S.eid)].sort();
    const recK = setOf(k, Lk, both);
    const recK1 = setOf(k + 1, L1, both);
    const got = {};
    for (const d of firstK) got[`k@${w.nodes.indexOf(d)}`] = await post(d, recK);
    for (const d of firstK1) got[`k1@${w.nodes.indexOf(d)}`] = await post(d, recK1);
    // the other set reaches each seat a moment later: refused by #signGuard
    for (const d of firstK) got[`k1late@${w.nodes.indexOf(d)}`] = await post(d, recK1);
    for (const d of firstK1) got[`klate@${w.nodes.indexOf(d)}`] = await post(d, recK);
    // RULING #4357 2 (kanban #4087): the split is not undone by any seat - both batches LAPSE 10 s after their cutoffs (#4356) and the book goes on
    const early = await leaderOf(k + 2).orderBook.lead(w.rid, k + 2).catch((e) => ({ ok: false, why: e.message }));
    assert.equal(early.ok, false, 'before the lapse the book waits on k');
    skipTo((k + 2) * B + 10000 + 50);
    const T = await order(5, YES, 60);
    const kN = Math.floor(testNow() / B) + 1;
    await untilCutoff(kN);
    const led = await leaderOf(kN).orderBook.lead(w.rid, kN).catch((e) => ({ ok: false, why: e.message }));
    const statesN = w.nodes.map((d) => d.orderBook.batchState(w.rid, kN));
    const rowN = w.nodes[0].round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), kN);
    const ordersN = rowN ? JSON.parse(rowN.record).orders : [];
    const states = w.nodes.map((d) => `${d.orderBook.batchState(w.rid, k)}/${d.orderBook.batchState(w.rid, k + 1)}`);
    console.log('  MEASURED sm1-market-6:', JSON.stringify({ k, kN, posts: got, states, decided: (led.decided || []).map((d) => [Number(d.k), d.state]), why: led.why || null, statesN }, null, 1));
    assert.ok(statesN.filter((x) => x === 'CERTIFIED').length >= 5, `the book is frozen: batch ${kN} after the lapse is not certified (${led.why}) - ${states.join(', ')}`);
    assert.ok(ordersN.includes(toHex(T.eid)) && !ordersN.some((o) => both.includes(o)), 'R and S are matched again in a later batch');
    // two faulty seats of the k signers also sign k+1: k+1 certifies, and k never can (its honest signers hold R in k+1... and the k+1 ones R in k)
    const id1 = bookBatchId({ roundId: w.rid, k: BigInt(k + 1), orderIds: both });
    const sigs = [...firstK1, ...firstK.slice(0, 2)].map((d) => ({ seat: toHex(d.round.pubkey), signature: toHex(schnorr.sign(id1, d.round.identity.secret)) }));
    for (const d of w.nodes) await post(d, null, `/batch-certificate?round=${rid}`, JSON.stringify({ record: recK1, sigs }));
    const after = w.nodes.map((d) => `${d.orderBook.batchState(w.rid, k)}/${d.orderBook.batchState(w.rid, k + 1)}`);
    console.log('  MEASURED sm1-market-6 k+1 certified later:', JSON.stringify(after));
    assert.ok(w.nodes.every((d) => d.orderBook.batchState(w.rid, k + 1) === 'CERTIFIED'), `k+1's late certificate does not win: ${after.join(', ')}`);
    assert.ok(w.nodes.every((d) => d.orderBook.batchState(w.rid, k) !== 'CERTIFIED'), 'k is certified too: R and S filled twice');
  } finally { await w.close(); }
});

test('wf1489 sm1 market 6 (#4357 1, option D): the next leader leaves out the orders of a batch whose set is still being led - no overlap, both certify', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const who = (n) => ({ ...LOSER, name: `sm1m6d${n}`, key: b32(0xf0 + n), worldSecret: b32(0) });
  const order = (n, outcome, c) => lockAndPlay(w, who(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  try {
    const R = await order(0, YES, 70);
    const S = await order(1, NO, 35);
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k + 1);
    const Lk = leaderOf(k), L1 = leaderOf(k + 1);
    // k's leader is still collecting its proposals (slow peers) when k+1's leader starts: it says so in its proposals. k+1's leader asks it
    // again while it leads (kanban #5213, ruling 15989 1), so k's lead goes on meanwhile and ends with its set certified
    Lk.orderBook.leadingNow.add(`${toHex(w.rid)}:${k}`);
    const led1 = L1.orderBook.lead(w.rid, k + 1);
    await wait(100);
    Lk.orderBook.leadingNow.delete(`${toHex(w.rid)}:${k}`);
    const gk = await Lk.orderBook.lead(w.rid, k);
    const g1 = await led1;
    const both = [toHex(R.eid), toHex(S.eid)].sort();
    const stateK = w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
    console.log('  MEASURED #4357-D:', JSON.stringify({ k1: { ok: g1.ok, empty: !!g1.empty, orders: (g1.orderIds || []).length, why: g1.why || null }, k: { ok: gk.ok, orders: (gk.orderIds || []).length, why: gk.why || null }, stateK }));
    assert.ok(!(g1.orderIds || []).some((o) => both.includes(o)), 'k+1 took the orders of the batch still being led');
    assert.ok(stateK.every((x) => x === 'CERTIFIED'), `k is not certified: ${stateK.join(',')} (${gk.why})`);
  } finally { await w.close(); }
});
