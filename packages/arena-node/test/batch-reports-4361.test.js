// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RULED #4361 (b), comment 12661: THE LEADER SHOWS ITS WORK. A batch record carries the signed proposals of every seat that answered; a seat refuses an
// omission only for an order the threshold of those proposals names tradable, a record whose proposals do not verify, and a record that drops
// its own in-time proposal. (order-locks.test.js measures the accepted omission: an order verified at 3 of 7 seats leaves the market moving.)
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
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { proposalDigest } from '../src/order-batch.js';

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
