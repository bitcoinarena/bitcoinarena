// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3757: ONE SEAT LISTS 64 OLD BATCHES IT NEVER HANDED OUT, AND THE NEXT BATCH'S SET WAITED BEHIND THEIR VOID ASKS IN EACH SEAT'S LANE, PAST ITS
// LIMIT. The asks go beside the lane now, eight at a time; what is decided still reaches a seat before the set (model spec/tla/lead-lanes).
// All times are at least five times the real ones: the seven seats share this process, and at the real pace its CPU is what the test would measure.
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

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-3757', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 4500000n, protocolVersion: 40, marketKind: 'book' };
const B = 2500, RTT = 500, WITHHELD = 64;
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

/** Seven seats and two crossing orders, at five times the real pace or at `intervalMs` and `lagMs`; `play(w, leaderOf)` runs on it. */
async function market(play, { intervalMs = B, lagMs = null } = {}) {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 9000000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 520 * intervalMs);
    for (const d of w.nodes) Object.assign(d.orderBook, { intervalMs, lagMs, fetchTimeoutMs: 5000 });
    await lockAndPlay(w, player(1), { noMarks: true, pick: YES, order: cents(60) });
    await lockAndPlay(w, player(2), { noMarks: true, pick: NO, order: cents(55) });
    await play(w, (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k)));
  } finally { await w.close(); }
}

/** `bad` lists WITHHELD batches of its own from below batch k in every proposal. */
function list(w, bad, k) {
  const items = makeHeldBack(w, bad, k - 40, WITHHELD), proposal = bad.orderBook.proposal.bind(bad.orderBook);
  bad.orderBook.proposal = (rid, kk) => { const p = proposal(rid, kk); return { ...p, pending: [...p.pending, ...items] }; };
}

// The work of this lead takes about 14 s when no limit cuts it, more on a busy machine: a limit of 30 s. In a seat's lane the asks and voids alone take 32 s and more (kanban #8422).
test("kanban #3757: 64 old batches one seat withheld do not hold the next batch's set past its limit", { timeout: 170000 }, async () => {
  const intervalMs = 8000, lagMs = 30000;
  await market(async (w, leaderOf) => {
    const bad = w.nodes[1];
    let k = Math.floor(testNow() / intervalMs) + 1;
    while (leaderOf(k) === bad) k++;
    list(w, bad, k);

    // the leader's requests to each seat; one seat takes its voids slowly, so some are on their way as the set is built
    const L = leaderOf(k), book = L.orderBook, slow = w.nodes.find((d) => d !== L && d !== bad);
    const seatOf = (url) => new URL(url).port, flying = new Map(), most = { ask: 0, void: 0 };
    let owed = null, early = 0;
    const fetcher = book.fetcher, acceptSynced = book.acceptSynced.bind(book);
    book.acceptSynced = async (...x) => { const a = await acceptSynced(...x); owed = new Set([...flying].filter(([, f]) => f.kind === 'void').map(([id]) => id)); return a; };
    book.fetcher = async (url, init) => {
      const path = new URL(url).pathname, seat = seatOf(url), kind = { '/batch-void-ask': 'ask', '/batch-void': 'void', '/batch': 'set' }[path];
      const id = Symbol(path);
      if (kind === 'set' && [...owed].some((x) => flying.get(x)?.seat === seat)) early++;
      if (kind) { flying.set(id, { kind, seat }); init.signal.addEventListener('abort', () => flying.delete(id), { once: true }); }   // one given up is not on its way
      if (kind in most) most[kind] = Math.max(most[kind], [...flying.values()].filter((f) => f.kind === kind && f.seat === seat).length);
      try { await wait(kind === 'void' && seat === String(slow.port) ? 3 * RTT : RTT); return await fetcher(url, init); } finally { flying.delete(id); }
    };
    skipTo((k + 1) * intervalMs);
    const r = await book.lead(w.rid, k);
    const tookMs = testNow() - (k + 1) * intervalMs;
    console.log('  MEASURED #3757:', JSON.stringify({ tookMs, limitMs: Math.min(book.maxLagMs, 7 * intervalMs), certified: r.certified, orders: r.orderIds?.length, most, owed: owed?.size, early, why: r.why }));
    assert.equal(r.certified, true, r.why || JSON.stringify(r.refused));
    assert.equal(r.orderIds.length, 2);
    assert.equal(r.decided.filter((d) => d.state === 'VOID').length, WITHHELD);
    assert.deepEqual(most, { ask: 8, void: 8 }, 'a seat is asked, and told, eight lapsed batches at a time');
    assert.ok(owed.size > 0, 'no void was on its way as the set was built');
    assert.equal(early, 0, 'a seat was handed the set before a void decided ahead of it');
  }, { intervalMs, lagMs });
});

// The set is built late in this lead, and its trip shares the time left with the work of all seven seats: at the pace above a busy machine did not
// finish it (kanban #7753). So an interval of 8 s, a lead no longer than one, and slow proposals: the set has about three times as long.
test('kanban #3757: a lead ends with its result, not with the asks on 128 old batches nobody decides', { timeout: 170000 }, async () => {
  const intervalMs = 8000;
  await market(async (w, leaderOf) => {
    const bad = w.nodes.slice(1, 3);
    let k = Math.floor(testNow() / intervalMs) + 1;
    while (bad.includes(leaderOf(k))) k++;
    for (const d of bad) list(w, d, k);
    // the two seats and a third answer no ask on an old batch: four decline it, one too few
    const L = leaderOf(k), book = L.orderBook, silent = new Set([...bad, w.nodes.find((d) => d !== L && !bad.includes(d))].map((d) => String(d.port)));
    const { fetcher } = book, flying = new Set();
    let asks = 0, certified = false, certificates = 0, landing = null;   // landing: the certificates on their way as the first old ask after them was given up
    book.fetcher = async (url, init) => {
      const { pathname, port } = new URL(url);
      if (pathname === '/batch-certificate') { certified = true; certificates++; try { await wait(RTT / 5); return await fetcher(url, init); } finally { certificates--; } }
      if (pathname !== '/batch-void-ask') { await wait(pathname === '/batch-proposal' ? RTT : RTT / 5); return fetcher(url, init); }
      const id = Symbol(port);
      asks++; flying.add(id); init.signal.addEventListener('abort', () => { flying.delete(id); if (certified) landing ??= certificates; }, { once: true });
      try { if (silent.has(port)) await new Promise((_, no) => { init.signal.addEventListener('abort', () => no(new Error('given up')), { once: true }); }); return await fetcher(url, init); } finally { flying.delete(id); }
    };
    skipTo((k + 1) * intervalMs);
    const r = await book.lead(w.rid, k), tookMs = testNow() - (k + 1) * intervalMs, atEnd = asks, still = flying.size;
    await new Promise(setImmediate);
    console.log('  MEASURED #3757, 128:', JSON.stringify({ tookMs, limitMs: book.maxLagMs, timings: r.timings, asks: atEnd, flying: still, asksAfter: asks - atEnd, landing, why: r.why }));
    assert.equal(r.certified, true, r.why);
    assert.equal(r.orderIds.length, 2);
    assert.equal(r.decided.filter((d) => d.state === 'LAPSED').length, 2 * WITHHELD);
    assert.deepEqual([still, asks - atEnd], [0, 0], 'an old batch is still asked about after the lead');
    assert.ok(landing > 0, 'the old asks were given up only after the certificates had landed: the lead waited on them');
    assert.ok(tookMs < r.timings.certifiedMs + 2 * RTT, `the lead took ${tookMs} ms`);
  }, { intervalMs, lagMs: intervalMs });
});
