// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 seat-entry 1 (angle: ONE malicious seat operator). The leader of batch k is one seat (k mod n). A player's signed cancel of
// a resting order reaches every seat before batch k's cutoff (each seat holds it, received before the cutoff, and would propose it). The
// leader of k - one bonded seat, running modified code - leaves that cancel out of its set and puts in a crossing order of its own
// (a colluder's, locked in time). Every honest seat's #check asks only that each item it carries stands, never that a cancel it holds from
// before the cutoff is carried, so they sign, the set is certified, and the cancelled order fills at its stale limit against the colluder.
// SAFE BEHAVIOUR: a seat does not sign a batch that fills an order whose standing cancel it held before that batch's cutoff
// (the cancelled order stays unfilled).
// 2.0 (RULED #4418, kanban #4164; version 40): each seat's signed proposal names the cancels and sells it holds; the leader's record carries the
// proposals (#4361), and a seat refuses a batch that omits a cancel the threshold of them name. The next honest leader carries it.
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
import { bookBatchId, cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

// A VERSION-40 ROUND ON THE FIXTURE'S STOCK LOCKS: the regtest named-claim point moved above the fixture's census height (the harness switch
// ARENA_TEST_NAMED_CLAIM_HEIGHT, arena-lock.js), so the round keeps stock LNv2 locks while its batches follow version 40's rules
process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q90-1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q90-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('q90-1: the leader of one batch drops a cancel every seat held before the cutoff and fills the cancelled order', { timeout: 170000 }, async () => {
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
  const crafted = (k, { orders = [], cancels = [], reports }) => {
    const L = leaderOf(k);
    const ids = [...orders, ...cancels.map((c) => toHex(cancelId({ roundId: w.rid, entryId: fromHex(c.entry) })))];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    const record = { k: String(k), orders: [...orders].sort(), cancels, sells: [], leader: toHex(L.round.pubkey), reports };
    record.leaderSig = toHex(schnorr.sign(id, L.round.identity.secret));
    return record;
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
    // X bids for Up at 0.60 and rests (nobody on the other side) - certified in an honest batch
    const X = await order(0, YES, 60);
    const b1 = await batch();
    assert.equal(b1.certified, true);
    assert.equal(pos(X).cost, 0n, 'X rests unfilled');
    // X's player cancels: every seat takes the signed cancel (POST /cancel)
    const cancelBody = ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session);
    const cancelled = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(X.eid)}`, { method: 'POST', body: cancelBody }).then((r) => r.status)));
    // the colluder's Down at 0.45 crosses X's stale Up at 0.60, locked in time at every seat
    const Y = await order(1, NO, 45);
    // the next batch: every seat's own proposal carries X's cancel (received before the cutoff)
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const proposals = w.nodes.map((d) => d.orderBook.proposal(w.rid, k));
    const seatsProposingCancel = proposals.filter((p) => p.cancels.some((c) => c.entry === toHex(X.eid))).length;
    // ITS LEADER - one seat - leaves the cancel out and carries the colluder's order, showing the seats' real signed proposals (#4361)
    const reports = proposals.map((p) => ({ seat: p.seat, orders: p.orders, ...(p.events ? { events: p.events } : {}), signature: p.signature }));
    const pushed = await push(crafted(k, { orders: [toHex(Y.eid)], reports }));
    const xPos = pos(X);
    const facts = { cancelStatuses: cancelled, seatsProposingCancel, k, leaderSeat: k % 7, pushed, xCost: String(xPos.cost), xCancelled: xPos.cancelled,
      yCost: String(pos(Y)?.cost ?? 'none') };
    console.log('  MEASURED q90-1:', JSON.stringify(facts));
    assert.equal(seatsProposingCancel, 7, 'the scenario needs X\'s cancel held at every seat before the cutoff');
    assert.ok(proposals.every((p) => Array.isArray(p.events)), 'a version-40 proposal names its cancels and sells');
    assert.equal(pushed.signed, 0, `the batch dropping a cancel all seven proposals name was signed by ${pushed.signed}: ${JSON.stringify(pushed.refused)}`);
    // THE NEXT HONEST LEADER CARRIES IT: X is cancelled, never filled
    const b3 = await batch();
    assert.equal(b3.certified, true, JSON.stringify(b3));
    assert.equal(pos(X).cancelled, true, 'the next honest batch carries X\'s cancel');
    assert.equal(xPos.cost, 0n, `X's order filled (cost ${xPos.cost} msat) in batch ${k} though every seat held its player's cancel from before the cutoff: `
      + `the leader seat alone dropped it and ${pushed.signed} seats signed`);
  } finally { await w.close(); }
});
