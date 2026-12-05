// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4261, ruling #4432 (c) (comment 13129), version 40: a batch leader carried a sell or cancel no seat took in time (its own player's,
// signed after seeing the book - a last look - or after the close). From version 40 a follower signs a carried cancel or sell only when at
// least f + 1 of the signed proposals the record carries name it: at least one honest seat took it before the cutoff.
// Harness of wf1489-q90-seat-entry-1.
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

test('kanban #4261 / ruling #4432 (c), version 40: a leader carries a cancel no seat took (its own player\'s, never posted) - fewer than f + 1 carried proposals name it, no seat signs', { timeout: 170000 }, async () => {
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
    const X = await order(0, YES, 60);
    const b1 = await batch();
    assert.equal(b1.certified, true);
    const Y = await order(1, NO, 45);
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const proposals = w.nodes.map((d) => d.orderBook.proposal(w.rid, k));
    const reports = proposals.map((p) => ({ seat: p.seat, orders: p.orders, ...(p.events ? { events: p.events } : {}), signature: p.signature }));
    // X's player signs a cancel now (a last look: Y crosses X) and hands it to NO seat; the leader carries it with the seats' real proposals
    const cancel = { entry: toHex(X.eid), signature: toHex(ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session)) };
    const pushed = await push(crafted(k, { orders: [toHex(Y.eid)], cancels: [cancel], reports }));
    console.log('  MEASURED 4261 v40:', JSON.stringify(pushed));
    assert.equal(pushed.signed, 0, `a cancel no carried proposal names was signed by ${pushed.signed} seats`);
    assert.ok(pushed.refused.every((r) => /fewer than 3|never reached this seat/.test(r)), JSON.stringify(pushed.refused));
  } finally { await w.close(); }
});
