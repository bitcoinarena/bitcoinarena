// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4493 (#1489 state machine audit wf1489-sm1-market-9, markets, SM-1 BATCH x the return door, after #4467): standing() now reads a LAPSED batch as holding only
// the orders its set names (#4467), but a lapsed batch is still certified later (lead() takes a pending k once the threshold's signatures are
// seen; certify() has no lapse bound; BATCH_LAPSE_MS doc: "a certificate of k taken later certifies it ... with the effect it would have had at
// its cutoff"). Resting order R (certified in b0) is not in k's set, but k's order Y crosses it. Five seats sign k in time, one of them is
// unreachable for a while: four signatures are seen, k lapses, R's cancel is certified above k, every reachable seat reads R as cancelled,
// unfilled, decided and GET /forfeit hands R's return out at six seats. The fifth signer comes back, the next leader certifies k from its
// proposal, and R is FILLED by k - "no threshold of seats returns a lock a certified batch filled" (standing()) is broken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-sm1m9', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `sm1m9${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('#4493: a resting order a lapsed batch would fill is not returned as cancelled, so its late certificate fills no returned lock', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const post = async (d, path, rec) => { const r = await fetch(`${base(d)}${path}?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) }); const t = await r.text(); return { status: r.status, t }; };
  let away = null;   // kanban #5230: the seat off the network now - its batches are passed over, it leads nothing
  const leadNext = async () => {
    let k = Math.floor(testNow() / B) + 1;
    while (away && leaderOf(k) === away) k++;
    await untilCutoff(k);
    const got = await leaderOf(k).orderBook.lead(w.rid, k).catch((e) => ({ ok: false, why: e.message }));
    return { k, ...got };
  };
  try {
    // R rests on the book (certified in b0, nothing crosses it)
    const R = await order(0, YES, 70);
    const b0 = await leadNext();
    const certR = w.nodes.filter((d) => d.orderBook.batchState(w.rid, b0.k) === 'CERTIFIED').length;
    // Y crosses R (NO at 40 vs YES at 70). Batch k = {Y}: five seats (the threshold) sign it in time, but one of them (S5) drops off the
    // network right after (its proposals do not reach the leaders): four signatures are seen, k lapses 10 s after its cutoff
    const Y = await order(1, NO, 40);
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const Lk = leaderOf(k);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 4)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(Y.eid)] });
    const recK = { k: String(k), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    const posts = [];
    for (const d of signers) { const r = await post(d, '/batch', recK); posts.push(`${r.status} ${r.t.slice(0, 60)}`); }
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k) === 'SIGNED'), `k signed by its five: ${posts.join(' | ')}`);
    const S5 = signers[4];
    const orig = new Map(w.nodes.map((d) => [d, d.orderBook.fetcher]));
    const cut = (on) => { away = on ? S5 : null; for (const d of w.nodes) { const f = orig.get(d); d.orderBook.fetcher = on ? (u, o) => (String(u).includes(`:${S5.port}/`) ? Promise.reject(new Error('S5 unreachable')) : f(u, o)) : f; } };
    cut(true);
    skipTo((k + 1) * B + 10000 + 50);
    // kanban #5230: an unreachable seat leads nothing anyone sees, so leadNext passes S5's batches over while it is cut. S5 still reaches the
    // others: had it led one, it read its own and the four others' signatures over k in their pending lists and certified k before R's
    // cancel (k mod 7 put S5 first after the skip in 1 run of 7 - the flake). The clock goes to S5's next batch, so every run passes one over.
    { let j = Math.floor(testNow() / B) + 1; while (leaderOf(j) !== S5) j++; skipTo((j - 1) * B + 20); }
    // R's player cancels R; the next batch (not led by S5) carries the cancel and is certified by the six reachable seats
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: R.eid }), R.session);
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(R.eid)}`, { method: 'POST', body: sig })));
    let b2 = await leadNext();
    while (leaderOf(b2.k) === S5 || !b2.ok) b2 = await leadNext();
    const live = w.nodes.filter((d) => d !== S5);
    const certCancel = live.filter((d) => d.orderBook.batchState(w.rid, b2.k) === 'CERTIFIED').length;
    const before = live.map((d) => { const s = d.orderBook.standing(w.rid, R.eid); return { signedK: signers.includes(d), kState: d.orderBook.batchState(w.rid, k), cancelled: !!s.cancelled, filled: !!s.filled, inPending: !!s.inPending }; });
    const forfeits = [];
    for (const d of live) { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(R.eid)}`); forfeits.push(`${r.status} ${(await r.text()).slice(0, 70)}`); }
    // S5 is back: the next leader reads its proposal, whose pending list carries its signature over k - the fifth
    cut(false);
    let b3 = await leadNext();
    for (let i = 0; i < 4 && !w.nodes.some((d) => d.orderBook.batchState(w.rid, k) === 'CERTIFIED'); i++) b3 = await leadNext();
    const certs = [];
    const after = live.map((d) => { const s = d.orderBook.standing(w.rid, R.eid); return { kState: d.orderBook.batchState(w.rid, k), cancelled: !!s.cancelled, filled: !!s.filled, inPending: !!s.inPending }; });
    console.log('  MEASURED sm1-market-9:', JSON.stringify({ b0: { k: b0.k, certR }, k, posts, b2: { k: b2.k, ok: b2.ok, why: b2.why || null, certCancel }, before, forfeits, b3: { k: b3.k, ok: b3.ok, why: b3.why || null }, after }, null, 1));
    assert.ok(certR >= 5 && certCancel >= 5, 'the book moved on past the lapsed batch');
    // kanban #4493: every seat that holds k signed replays k in its place and finds R filled by it - R waits there, so no threshold of seats
    // returns R's locks (the forfeit gathers fewer than its signer nodes); k's late certificate then fills an order no seat handed back
    assert.ok(before.filter((v) => v.signedK).every((v) => v.inPending), `every seat holding lapsed batch ${k} holds R for it: ${JSON.stringify(before)}`);
    assert.ok(forfeits.every((f) => !f.startsWith('200')), `no seat hands R's return out while k can still fill it: ${forfeits.join(' | ')}`);
    assert.ok(after.some((v) => v.kState === 'CERTIFIED'), 'the lapsed batch was certified late');
  } finally { await w.close(); }
});
