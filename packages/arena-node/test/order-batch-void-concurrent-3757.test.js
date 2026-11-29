// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3757 (follow-up of #3537): bare-ask batch voids at the leader are decided concurrently with bounded fan-out instead of one k
// after another. Before the fix, one seat listing 64 of its own never-handed-out k's forced 64 x 2 serial round trips (decline ask +
// void post) into one batch, blowing past the batch lag budget over any real network latency. With bounded concurrent fan-out:
//   1. 64 held-back k's from one seat with per-request network delay at the seats all void in a small multiple of one round trip, the
//      batch certifies, and a second round listing the same 64 k's skips them all (#3537).
//   2. 16 held-back k's with default maxLagMs (2000 ms at B = 500 ms) and 80 ms per-request delay certify inside the default lag budget
//      (before the fix, 16 x 2 x 80 ms = 2560 ms blew past maxLagMs and failed to certify).
//   3. Mixed pending set: bare-ask voids before a #2103 #lateSign batch (including one held SIGNED at an unsigned seat of the late-sign
//      batch) complete at every seat BEFORE #lateSign runs so #signGuard passes, and bare-ask voids after the late-sign batch wait until
//      it is decided.
//   4. Deterministic PENDING refusal: if one bare-ask k cannot be decided, lead() refuses naming the lowest-k undecided batch and does
//      not sign the new batch.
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
  skipTo(Number(w.c.committeeTimeMs) + 460 * B);
  // All 7 seats share one thread here (64 voids cost ~2-2.5 s of single-thread Schnorr CPU); allow that local CPU while keeping the lag
  // cap far below the serial 64 x 2 x 80 ms = 10,240 ms network latency.
  for (const d of w.nodes) { d.orderBook.intervalMs = B; d.orderBook.lagMs = 6000; }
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
    const items = makeHeldBack(w, bad, k1, ITEMS);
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
    // Serial 64 x 2 x 80 ms = 10,240 ms of network latency alone (plus ~2.5 s CPU = ~12.7 s).
    // Concurrent bounded fan-out completes in a small multiple of RTT_MS (well below 6,000 ms even with single-thread CPU).
    assert.ok(ms1 < 6000, `64 bare-ask voids with ${RTT_MS} ms seat delay took ${ms1} ms (serial is >10,000 ms; expected bounded concurrent fan-out <6,000 ms)`);
    assert.ok(stats1.maxInFlight > 6 && stats1.maxInFlight < ITEMS * 6, `expected bounded concurrent fan-out across multiple k's, saw maxInFlight=${stats1.maxInFlight}`);
    // Round 2 skips already-VOID k's (#3537).
    assert.equal(r2.certified, true, r2.why);
    assert.equal(r2.decided.length, 0, 'round 2 re-decided already-VOID k\'s');
  } finally { await w.close(); }
});

test('#3757: 16 held-back k\'s with default maxLagMs and 80 ms per-request delay certify inside the default lag budget', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 130 * B);
  for (const d of w.nodes) d.orderBook.intervalMs = B; // default maxLagMs = 2*500 + 1000 = 2000 ms
  const order = (n, outcome, c) => lockAndPlay(w, player(n + 10), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const RTT_MS = 80;
  const ITEMS = 16;
  try {
    await order(1, YES, 60); await order(2, NO, 55);
    const bad = w.nodes[1];
    let k = Math.floor(testNow() / B) + 2;
    while (bad.orderBook.leads(w.rid, k)) k++;
    const items = makeHeldBack(w, bad, k, ITEMS);
    const origProp = bad.orderBook.proposal.bind(bad.orderBook);
    bad.orderBook.proposal = (rid, kk) => { const p = origProp(rid, kk); return { ...p, pending: [...(p.pending || []), ...items] }; };
    await untilCutoff(k);
    const L = leaderOf(k);
    const delayed = wrapDelay(L.orderBook, RTT_MS);
    let res, ms;
    try {
      const t0 = Date.now();
      res = await L.orderBook.lead(w.rid, k);
      ms = Date.now() - t0;
    } finally {
      delayed.restore();
      bad.orderBook.proposal = origProp;
    }
    console.log('  MEASURED #3757 (16 held-back default lag):', JSON.stringify({
      rttMs: RTT_MS, items: ITEMS, ms, certified: res.certified, decided: (res.decided || []).length,
      why: res.why || null, refused: res.refused, stats: delayed.stats(),
    }));
    // Serial 16 x 2 x 80 ms = 2,560 ms > default maxLagMs (2,000 ms), so before the fix the batch fails to certify.
    assert.equal(res.ok, true, res.why);
    assert.equal(res.certified, true, `batch did not certify within default maxLagMs (took ${ms} ms): ${JSON.stringify(res.refused)}`);
    assert.equal(res.decided.length, ITEMS);
    assert.ok(ms < 1900, `16 bare-ask voids took ${ms} ms (expected well below default maxLagMs 2000 ms)`);
  } finally { await w.close(); }
});

test('#3757: bare-ask voids before a #lateSign batch finish at every seat before #lateSign/#signGuard runs, and later bare-ask voids wait for it', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 80 * B);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n + 20), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  let downClosed = false;
  try {
    const R = await order(1, YES, 70);
    const S = await order(2, NO, 35);
    await order(3, YES, 61);
    await order(4, NO, 50);
    const kEarly = Math.floor(testNow() / B) + 1;
    const LEarly = leaderOf(kEarly);
    const kLate = kEarly + 1;
    const LLate = leaderOf(kLate);
    const down = w.nodes.find((d) => d !== LEarly && d !== LLate);
    const origClose = down.close.bind(down);
    down.close = async () => { if (!downClosed) { downClosed = true; await origClose(); } };
    await down.close();
    const live = w.nodes.filter((d) => d !== down);

    // Choose a live unsigned seat of kLate that ALSO holds kEarly SIGNED: if kEarly is not voided at that seat before kLate's #lateSign
    // arrives, #signGuard rejects kLate ("batch kEarly is not decided at this seat") and kLate freezes!
    const lateSigners = [LLate, ...live.filter((d) => d !== LLate && d !== LEarly).slice(0, 3)];
    const lateUnsigned = live.filter((d) => !lateSigners.includes(d)); // [LEarly, one other live seat]
    assert.equal(lateSigners.length, 4);
    assert.equal(lateUnsigned.length, 2);

    // Sign kEarly at LEarly + the other lateUnsigned seat (2 seats -> 4 unsigned live seats >= 3 -> bare-ask void).
    await untilCutoff(kEarly);
    const earlyId = bookBatchId({ roundId: w.rid, k: BigInt(kEarly), orderIds: [toHex(R.eid)] });
    const earlyRec = { k: String(kEarly), orders: [toHex(R.eid)], cancels: [], sells: [], leader: toHex(LEarly.round.pubkey), leaderSig: toHex(schnorr.sign(earlyId, LEarly.round.identity.secret)) };
    for (const d of lateUnsigned) {
      const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(earlyRec) });
      assert.equal(r.status, 201, await r.text());
    }

    // Sign kLate at the 4 lateSigners (none of them signed kEarly -> their #signGuard accepts kLate; 1 down + 2 live unsigned -> #lateSign).
    await untilCutoff(kLate);
    const lateIds = [toHex(R.eid), toHex(S.eid)].sort();
    const lateId = bookBatchId({ roundId: w.rid, k: BigInt(kLate), orderIds: lateIds });
    const lateRec = { k: String(kLate), orders: lateIds, cancels: [], sells: [], leader: toHex(LLate.round.pubkey), leaderSig: toHex(schnorr.sign(lateId, LLate.round.identity.secret)) };
    for (const d of lateSigners) {
      const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(lateRec) });
      assert.equal(r.status, 201, await r.text());
    }

    // Advance past kLate so a fresh batch kNext can run, and have bad list extra bare-ask k's BOTH before kLate AND after kLate.
    const bad = lateUnsigned[0];
    let kNext = kLate + 25;
    while (leaderOf(kNext) === down || leaderOf(kNext) === bad) kNext++;
    const beforeItems = makeHeldBack(w, bad, kEarly, 3);
    const afterItems = makeHeldBack(w, bad, kNext, 3).filter((x) => Number(x.k) > kLate);
    assert.ok(afterItems.length >= 2, 'need bare-ask items strictly after kLate');

    // Inject extra delay specifically on kEarly's void requests so that if kLate were launched concurrently with kEarly, kLate's #lateSign
    // would race ahead of kEarly's POST /batch-void and fail #signGuard!
    const LNext = leaderOf(kNext);
    const origFetch = LNext.orderBook.fetcher;
    const events = [];
    LNext.orderBook.fetcher = async (url, init) => {
      const u = String(url);
      if (u.includes(`/batch-void-ask?round=${rid}&k=${kLate}`)) events.push('late-ask-start');
      if (u.includes(`/batch-void?round=${rid}`)) {
        const parsed = JSON.parse(init.body);
        if (String(parsed.k) === String(kEarly)) {
          await wait(120);
          const resp = await origFetch(url, init);
          events.push('early-void-done');
          return resp;
        }
      }
      if (afterItems.some((x) => u.includes(`/batch-void-ask?round=${rid}&k=${x.k}`))) events.push('after-ask-start');
      if (u.includes(`/batch-certificate?round=${rid}`)) {
        const parsed = JSON.parse(init.body);
        if (String(parsed.record && parsed.record.k) === String(kLate)) {
          const resp = await origFetch(url, init);
          events.push('late-cert-done');
          return resp;
        }
      }
      return origFetch(url, init);
    };

    const origProp = bad.orderBook.proposal.bind(bad.orderBook);
    bad.orderBook.proposal = (r, kk) => { const p = origProp(r, kk); return { ...p, pending: [...(p.pending || []), ...beforeItems, ...afterItems] }; };

    await untilCutoff(kNext);
    let got;
    try {
      got = await LNext.orderBook.lead(w.rid, kNext);
    } finally {
      LNext.orderBook.fetcher = origFetch;
      bad.orderBook.proposal = origProp;
    }

    const ks = (got.decided || []).map((d) => `${d.k}:${d.state}`);
    console.log('  MEASURED #3757 (mixed lateSign):', JSON.stringify({ kEarly, kLate, kNext, ok: got.ok, certified: got.certified, why: got.why || null, decided: ks }));

    assert.equal(got.ok, true, `mixed pending lead failed: ${got.why}`);
    assert.equal(got.certified, true, `kNext did not certify: ${got.why}`);
    // Ascending k order preserved.
    for (let i = 1; i < got.decided.length; i++) assert.ok(Number(got.decided[i - 1].k) < Number(got.decided[i].k));
    // kEarly VOID everywhere, kLate CERTIFIED everywhere (via #lateSign), afterItems VOID everywhere.
    assert.equal(got.decided.find((d) => String(d.k) === String(kEarly))?.state, 'VOID');
    assert.equal(got.decided.find((d) => String(d.k) === String(kLate))?.state, 'CERTIFIED');
    for (const d of live) {
      assert.equal(d.orderBook.batchState(w.rid, kEarly), 'VOID');
      assert.equal(d.orderBook.batchState(w.rid, kLate), 'CERTIFIED');
      for (const a of afterItems) assert.equal(d.orderBook.batchState(w.rid, Number(a.k)), 'VOID');
    }
    // Verify strict barrier ordering: every early-void-done happened before any late-ask-start, and every late-cert-done before any after-ask-start.
    const lastEarlyDone = events.lastIndexOf('early-void-done');
    const firstLateAsk = events.indexOf('late-ask-start');
    const lastLateCert = events.lastIndexOf('late-cert-done');
    const firstAfterAsk = events.indexOf('after-ask-start');
    assert.ok(lastEarlyDone >= 0 && firstLateAsk > lastEarlyDone, `kLate ask started before kEarly void finished: ${events.join(',')}`);
    assert.ok(lastLateCert >= 0 && firstAfterAsk > lastLateCert, `post-late bare-ask started before kLate certified: ${events.join(',')}`);
  } finally { await w.close(); }
});

test('#3757: an undecided batch inside a concurrent bare-ask run stops lead() deterministically at the lowest-k PENDING batch', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 60 * B);
  const rid = toHex(w.rid);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n + 30), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  try {
    await order(1, YES, 60); await order(2, NO, 55);
    const bad = w.nodes[1];
    let k = Math.floor(testNow() / B) + 2;
    while (bad.orderBook.leads(w.rid, k)) k++;
    const items = makeHeldBack(w, bad, k, 6);
    const sortedKs = items.map((x) => Number(x.k)).sort((a, b) => a - b);
    const stuckLow = sortedKs[2];
    const stuckHigh = sortedKs[4];

    const origProp = bad.orderBook.proposal.bind(bad.orderBook);
    bad.orderBook.proposal = (r, kk) => { const p = origProp(r, kk); return { ...p, pending: [...(p.pending || []), ...items] }; };
    await untilCutoff(k);
    const L = leaderOf(k);
    const origFetch = L.orderBook.fetcher;
    // Refuse peer void-asks for both stuckLow (with delay) and stuckHigh (fast): lead() must still refuse naming stuckLow, never sign k.
    L.orderBook.fetcher = async (url, init) => {
      const u = String(url);
      if (u.includes(`/batch-void-ask?round=${rid}&k=${stuckLow}`)) {
        await wait(80);
        return new Response('refused', { status: 409 });
      }
      if (u.includes(`/batch-void-ask?round=${rid}&k=${stuckHigh}`)) return new Response('refused', { status: 409 });
      return origFetch(url, init);
    };
    let got;
    try {
      got = await L.orderBook.lead(w.rid, k);
    } finally {
      L.orderBook.fetcher = origFetch;
      bad.orderBook.proposal = origProp;
    }
    assert.equal(got.ok, false, 'lead() must refuse when a pending batch stays PENDING');
    assert.match(String(got.why), new RegExp(`batch ${stuckLow} is still undecided`), `expected lowest-k PENDING (${stuckLow}), got: ${got.why}`);
    assert.equal(L.orderBook.batchState(w.rid, k), 'ABSENT', 'new batch k must not be signed when an earlier batch stayed PENDING');
  } finally { await w.close(); }
});
