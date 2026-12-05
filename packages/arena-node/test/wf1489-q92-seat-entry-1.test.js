// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 seat-entry 1 (angle: ONE malicious seat operator). POST /sell refuses every sell at or after the market's entry close
// ("no sell after it"), and an honest seat proposes only events it received before the batch's cutoff. But a follower's #check holds
// only a batch's ORDERS to the cutoff and the close (received_ms); its SELLS (and cancels) are checked only for their signature and the
// ledger's backing - never for when they were made. So the leader of the market's last batch (its cutoff just after the close) - one
// bonded seat running modified code - carries a sell its own player key signed AFTER the close, and every honest seat signs and
// certifies it: the colluder's shares are sold into an honest resting bid after the market closed.
// SAFE BEHAVIOUR: no honest seat signs a batch carrying a sell that was never held by any seat before the market closed (the post-close
// sell does not execute; the seller's position and the resting buyer's cost stay as they were at the close).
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
import { bookBatchId, sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q92-1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q92-${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('q92-1: the leader of the last batch carries its own player\'s sell signed after the market closed, and every seat certifies it', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const batch = async () => {
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await leaderOf(k).orderBook.lead(w.rid, k);
    assert.equal(got.ok, true, got.why);
    return { ...got, k };
  };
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
    return { signed: sigs.length, certified, refused: answers.filter((a) => !a.ok).map((a) => a.why.slice(0, 160)) };
  };
  const pos = (e) => w.nodes[0].orderBook.ledger(w.rid).positions.get(toHex(e.eid));
  try {
    // X (the colluding seat operator's own player key) buys Up at 0.60 against Z's Down at 0.45: X holds Up shares
    const X = await order(0, YES, 60);
    const Z = await order(1, NO, 45);
    const b1 = await batch();
    assert.equal(b1.certified, true);
    const xBefore = pos(X);
    assert.ok(xBefore && xBefore.shares[YES] > 0n, 'X holds Up shares');
    // W, an honest player, rests a bid for Up at 0.70 before the close
    const W = await order(2, YES, 70);
    const b2 = await batch();
    assert.equal(b2.certified, true);
    const wBefore = pos(W);
    // THE MARKET CLOSES. The last batch is the one whose cutoff falls just after the close.
    const close = Number(w.c.entryCloseMs);
    const k = Math.floor(close / B);
    const cutoff = (k + 1) * B;
    assert.ok(cutoff > close && cutoff <= close + B);
    skipTo(cutoff + 20);
    // AFTER THE CLOSE X's player signs a sell of half its Up shares at 0.30
    const sharesMsat = xBefore.shares[YES] / 2n;
    const sell = { entry: toHex(X.eid), outcome: YES, price: '30000', sharesMsat: String(sharesMsat), nonce: '1' };
    const sid = sellId({ roundId: w.rid, entryId: X.eid, outcome: YES, price: 30000n, sharesMsat, nonce: 1n });
    sell.signature = toHex(ed25519.sign(sid, X.session));
    // every honest door refuses it (control): no seat holds it
    const doorStatus = await fetch(`${base(w.nodes[0])}/sell?round=${rid}`, { method: 'POST', body: JSON.stringify(sell) }).then(async (r) => `${r.status} ${(await r.text()).slice(0, 80)}`);
    // the last batch's leader - one seat - carries it anyway
    const L = leaderOf(k);
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(sid)] });
    const record = { k: String(k), orders: [], cancels: [], sells: [sell], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
    const pushed = await push(record);
    const xAfter = pos(X), wAfter = pos(W);
    const facts = { closeMs: close, cutoffMs: cutoff, signedAtMsAfterClose: cutoff + 20 - close, doorStatus, k, pushed,
      xUpBefore: String(xBefore.shares[YES]), xUpAfter: String(xAfter.shares[YES]),
      wCostBefore: String(wBefore?.cost ?? 'none'), wCostAfter: String(wAfter?.cost ?? 'none'), zCost: String(pos(Z)?.cost ?? 'none') };
    console.log('  MEASURED q92-1:', JSON.stringify(facts));
    assert.ok(/^409/.test(doorStatus), `the control: POST /sell after the close is refused at an honest door (${doorStatus})`);
    assert.ok(pushed.signed < w.needed, `${pushed.signed} of 7 seats signed (and ${pushed.certified} certified) a batch carrying a sell signed `
      + `${cutoff + 20 - close} ms after the market closed - a sell no honest door would take: X's Up shares went from ${xBefore.shares[YES]} to ${xAfter.shares[YES]}`);
  } finally { await w.close(); }
});

// ruling #4432 (comment 13129, kanban #4261): a sell posted to ONE seat shortly before the cutoff is handed on to every seat (relay) and signed
test('ruling #4432: a sell posted to one seat 100 ms before a cutoff reaches every seat by relay, and its batch certifies', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const pos = (e) => w.nodes[0].orderBook.ledger(w.rid).positions.get(toHex(e.eid));
  try {
    const X = await order(0, YES, 60);
    await order(1, NO, 45);
    let k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    assert.equal((await leaderOf(k).orderBook.lead(w.rid, k)).certified, true);
    await order(2, YES, 70);
    const xBefore = pos(X);
    k = Math.floor(testNow() / B) + 1;
    const cutoff = (k + 1) * B;
    assert.ok(cutoff < Number(w.c.entryCloseMs), 'a batch inside the market');
    skipTo(cutoff - 100);
    const sharesMsat = xBefore.shares[YES] / 2n;
    const sell = { entry: toHex(X.eid), outcome: YES, price: '30000', sharesMsat: String(sharesMsat), nonce: '7' };
    sell.signature = toHex(ed25519.sign(sellId({ roundId: w.rid, entryId: X.eid, outcome: YES, price: 30000n, sharesMsat, nonce: 7n }), X.session));
    const one = w.nodes.find((d) => !d.orderBook.leads(w.rid, k));
    const st = await fetch(`${base(one)}/sell?round=${rid}`, { method: 'POST', body: JSON.stringify(sell) }).then((r) => r.status);
    assert.equal(st, 201, 'the one seat takes it');
    await wait(300);   // the relay's travel (real time; the round clock stands)
    const held = w.nodes.filter((d) => d.orderBook.proposal(w.rid, k + 1).sells.length > 0).length;
    while (testNow() < cutoff + 20) await wait(5);
    const got = await leaderOf(k).orderBook.lead(w.rid, k);
    console.log('  RELAY:', JSON.stringify({ held, certified: got.certified, why: got.why }));
    assert.equal(held, 7, `the sell reached ${held} of 7 seats`);
    assert.equal(got.certified, true, got.why);
    const carried = w.nodes.filter((d) => d.orderBook.certificates(w.rid).some((c) => JSON.stringify(c).includes(sell.signature))).length;
    assert.ok(carried >= w.needed, `the certified batch carrying the sell is held at ${carried} seats`);
  } finally { await w.close(); }
});
