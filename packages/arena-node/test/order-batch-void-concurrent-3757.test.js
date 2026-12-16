// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3757: the 2.0 void ask always carries a record. Only lapsed batches cannot be signed late.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-3757', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `v3757_${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

function makeHeldBack(w, bad, beforeK, count) {
  const items = [];
  let kb = beforeK - 1;
  for (let it = 0; it < count; it++, kb--) {
    while (!bad.orderBook.leads(w.rid, kb)) kb--;
    const bid = bookBatchId({ roundId: w.rid, k: BigInt(kb), orderIds: [] });
    items.push({
      k: String(kb),
      batchId: toHex(bid),
      ownSig: null,
      record: {
        k: String(kb),
        orders: [],
        cancels: [],
        sells: [],
        leader: toHex(bad.orderBook.round.pubkey),
        leaderSig: toHex(schnorr.sign(bid, bad.orderBook.round.identity.secret)),
      },
    });
  }
  return items;
}

function wrapDelay(ob, delayMs) {
  const orig = ob.fetcher;
  let inFlight = 0, maxInFlight = 0, voidReqs = 0;
  ob.fetcher = async (url, init) => {
    const isVoid = String(url).includes('/batch-void-ask') || String(url).includes('/batch-void?');
    if (isVoid) {
      voidReqs++;
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
    }
    try {
      await wait(delayMs);
      return await orig(url, init);
    } finally {
      if (isVoid) inFlight--;
    }
  };
  return {
    stats: () => ({ voidReqs, maxInFlight }),
    restore: () => { ob.fetcher = orig; },
  };
}

test('#3757: 64 held-back k\'s from one seat with per-request seat delay void concurrently within a small multiple of one round trip', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  // Advance far enough past committeeTimeMs that all 64 of bad's earlier k's (64 * 7 = 448 slots) fall inside the round's book.
  skipTo(Number(w.c.committeeTimeMs) + 510 * B);
  // Measure overlap directly. Give the seven local seats room for signature verification under load.
  for (const d of w.nodes) { d.orderBook.intervalMs = B; d.orderBook.lagMs = 30000; }
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const RTT_MS = 80;
  const ITEMS = 64;
  try {
    await order(1, YES, 60); await order(2, NO, 55);
    const bad = w.nodes[1];
    let k1 = Math.floor(testNow() / B) + 2;
    while (bad.orderBook.leads(w.rid, k1)) k1++;
    const items = makeHeldBack(w, bad, k1 - 40, ITEMS);
    const origProp = bad.orderBook.proposal.bind(bad.orderBook);
    bad.orderBook.proposal = (rid, kk) => { const p = origProp(rid, kk); return { ...p, pending: [...(p.pending || []), ...items] }; };
    await untilCutoff(k1);
    const L1 = leaderOf(k1);
    const delayed = wrapDelay(L1.orderBook, RTT_MS);
    let r1, ms1;
    try {
      const t0 = Date.now();
      r1 = await L1.orderBook.lead(w.rid, k1);
      ms1 = Date.now() - t0;
    } finally {
      delayed.restore();
    }
    const stats1 = delayed.stats();

    // Round 2: bad lists the exact same 64 already-voided k's again -> #3537 skips all 64 (0 decided).
    await order(3, YES, 62); await order(4, NO, 54);
    let k2 = Math.floor(testNow() / B) + 2;
    while (bad.orderBook.leads(w.rid, k2)) k2++;
    await untilCutoff(k2);
    const L2 = leaderOf(k2);
    const delayed2 = wrapDelay(L2.orderBook, RTT_MS);
    let r2, ms2;
    try {
      const t0 = Date.now();
      r2 = await L2.orderBook.lead(w.rid, k2);
      ms2 = Date.now() - t0;
    } finally {
      delayed2.restore();
      bad.orderBook.proposal = origProp;
    }

    console.log('  MEASURED #3757 (64 held-back):', JSON.stringify({
      rttMs: RTT_MS, items: ITEMS, ms1, certified1: r1.certified, decided1: (r1.decided || []).length,
      why1: r1.why || null, stats1, ms2, certified2: r2.certified, decided2: (r2.decided || []).length,
    }));

    assert.equal(r1.ok, true, `round 1 failed: ${r1.why}`);
    assert.equal(r1.certified, true, `round 1 did not certify in ${ms1} ms: ${r1.why || JSON.stringify(r1.refused)}`);
    assert.equal(r1.decided.length, ITEMS, `expected all ${ITEMS} held-back k's to be decided`);
    // Decided list stays in strict ascending k order, and every seat holds all 64 VOID.
    for (let i = 1; i < r1.decided.length; i++) assert.ok(Number(r1.decided[i - 1].k) < Number(r1.decided[i].k), 'decided order must be ascending');
    for (const d of r1.decided) {
      assert.equal(d.state, 'VOID', `k ${d.k} state=${d.state}: ${d.why}`);
      for (const node of w.nodes) assert.equal(node.orderBook.batchState(w.rid, Number(d.k)), 'VOID');
    }
    assert.ok(stats1.maxInFlight > 6, 'the leader only asked one batch at a time');
    assert.ok(stats1.maxInFlight <= 8 * 6, 'at most eight batches ask the six peers at once');
    // Round 2 skips already-VOID k's (#3537).
    assert.equal(r2.certified, true, r2.why);
    assert.equal(r2.decided.length, 0, 'round 2 re-decided already-VOID k\'s');
  } finally { await w.close(); }
});
