// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack audit q91 (one malicious seat operator), seat-entry 2: ONE NON-LEADER SEAT'S PROPOSAL LISTS AN ORDER IT DOES NOT HOLD,
// THE HONEST LEADER BATCHES IT, AND THE BOOK FREEZES.
// An honest leader takes an order into batch k when at least `needed` proposals (GET /batch-proposal) list it (lead(), kanban #2103). A
// proposal is the serving seat's own unsigned word. So one seat M (not k's leader, modified code) lists every order it sees in the round's
// entries, locks verified or not. An order tradable at exactly needed - 1 = 4 honest seats at k's cutoff (the leader among them - a lock on
// its way to the last seats, the usual state of a fresh order) is then listed by 5 and goes into k. The 4 honest holders sign; M cannot
// (its own door refuses an order whose locks it never verified - or it just does not sign), and the 2 honest seats that got the lock a moment
// after the cutoff refuse it ("tradable here only after the cutoff"), at POST /batch and on every late-signature ask (#lateSign -> #check).
// 4 signatures >= n - needed + 1, so k can never be void (#3384); 3 declines (2 honest + M) < 5. k stays pending for good with all seven
// seats up and every later lead() refuses "batch k is still undecided": no fill, no settlement, every return door waits ("in a batch not
// decided yet"), every stake and fee lock of the market sits until its expiry.
// The safe behaviour: with at most one faulty seat (and all seven up), the batch an honest leader leads ends CERTIFIED or VOID at every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q91e2', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q91e2${n}`, key: b32(0xb0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 q91 seat-entry 2: one seat\'s proposal lists an order it does not hold; the honest leader\'s batch must still be decided', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  try {
    let k = Math.floor(testNow() / B) + 2;
    const L = leaderOf(k);                                     // honest leader of k
    const M = w.nodes[(w.nodes.indexOf(L) + 3) % 7];           // the one faulty seat, not k's leader
    const honest = w.nodes.filter((d) => d !== L && d !== M);
    const holders = [L, ...honest.slice(0, 3)];                // 4 honest seats verify the order's locks before k's cutoff
    const late = honest.slice(3);                              // 2 honest seats get them a moment after it
    // M's modified code: its GET /batch-proposal lists every order of the round it holds an entry of, locks verified or not
    const honestProposal = M.orderBook.proposal.bind(M.orderBook);
    M.orderBook.proposal = (roundIdBytes, kk) => {
      const p = honestProposal(roundIdBytes, kk);
      const all = M.round.entriesOf(roundIdBytes).filter(({ entry }) => entry.limitPrice !== undefined && entry.limitPrice !== null).map(({ entryId }) => toHex(entryId));
      return { ...p, orders: [...new Set([...p.orders, ...all])].sort() };
    };
    const R = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: cents(60), only: holders.map((d) => w.nodes.indexOf(d)) });
    while (leaderOf(k) !== L || testNow() > (k + 1) * B - 50) k += 1;
    await untilCutoff(k);
    const heldAtCutoff = w.nodes.map((d) => !!d.round.stakeLock(R.eid));
    // the locks reach the two late honest seats a moment after the cutoff (the player's relay); M never verifies them
    const locks = await (await fetch(`${base(L)}/order-locks?entry=${toHex(R.eid)}`)).json();
    const lateLocks = {};
    for (const d of late) {
      const s = await fetch(`${base(d)}/lock?entry=${toHex(R.eid)}`, { method: 'POST', body: JSON.stringify(locks.stake) });
      const f = await fetch(`${base(d)}/fee-lock?entry=${toHex(R.eid)}`, { method: 'POST', body: JSON.stringify(locks.fee) });
      lateLocks[w.nodes.indexOf(d)] = `${s.status}/${f.status}`;
    }
    // the honest leader leads k: R is listed by its 4 holders and by M = 5 = needed
    const first = await L.orderBook.lead(w.rid, k);
    // honest seats lead every later batch for three turns of the committee: k must be decided by one of them
    const leads = [];
    for (let j = k + 1; j <= k + 22; j++) {
      await untilCutoff(j);
      const g = await leaderOf(j).orderBook.lead(w.rid, j).catch((e) => ({ ok: false, why: e.message }));
      leads.push(`${g.ok} ${(g.why || '').replace(/\d{6,}/g, 'K').slice(0, 140)}`);
      if (w.nodes.every((d) => ['CERTIFIED', 'VOID'].includes(d.orderBook.batchState(w.rid, k)))) break;
    }
    const states = w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
    const standing = L.orderBook.standing(w.rid, R.eid);
    console.log('  MEASURED q91-seat-entry-2:', JSON.stringify({ k, leader: w.nodes.indexOf(L), faulty: w.nodes.indexOf(M), heldAtCutoff, lateLocks,
      first: { ok: first.ok, orderIds: first.orderIds, heldBy: first.heldBy, certified: first.certified, refused: (first.refused || []).map((x) => String(x).slice(0, 90)) },
      states, standing, leads: [...new Set(leads)] }, (key, v) => (typeof v === 'bigint' ? String(v) : v), 1));
    // RULING #4356 2 (kanban #4123; #4212/#4216 measured after it): a batch neither certified nor void lapses 10 s after its cutoff and the
    // book goes on - the next batch is certified, and no order of the lapsed batch is matched again
    const heldK = w.nodes.map((d) => d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k)).find(Boolean);
    const inK = heldK ? JSON.parse(heldK.record).orders : [];
    skipTo((k + 1) * B + 10000 + 50);
    const T = await lockAndPlay(w, { ...LOSER, name: 'q91e2-after', key: b32(0xee), worldSecret: b32(0) }, { noMarks: true, pick: YES, order: cents(55) });
    const kN = Math.floor(testNow() / B) + 1;
    await untilCutoff(kN);
    const led = await leaderOf(kN).orderBook.lead(w.rid, kN).catch((e) => ({ ok: false, why: e.message }));
    const statesN = w.nodes.map((d) => d.orderBook.batchState(w.rid, kN));
    const rowN = w.nodes.map((d) => d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), kN)).find(Boolean);
    const ordersN = rowN ? JSON.parse(rowN.record).orders : [];
    console.log('  MEASURED after the lapse:', JSON.stringify({ kN, decided: (led.decided || []).map((d) => [Number(d.k), d.state]), why: led.why || null, statesN }));
    assert.ok(statesN.filter((x) => x === 'CERTIFIED').length >= 5, `the book is frozen for good: batch ${kN} after k's lapse is not certified (${led.why}) - k ${states.join(', ')}`);
    assert.ok(ordersN.includes(toHex(T.eid)) && !ordersN.some((o) => inK.includes(o)), 'an order of the lapsed batch is matched again');
  } finally { await w.close(); }
});
