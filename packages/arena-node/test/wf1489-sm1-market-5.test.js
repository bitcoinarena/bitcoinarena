// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 state machine audit (markets, SM-1 BATCH): TWO OVERLAPPING LEADS SPLIT THE SEATS BETWEEN BATCH k AND k+1 - BOTH STAY
// PENDING FOR GOOD, WITH ALL SEVEN SEATS UP.
// The interval is 500 ms and a leader waits up to BATCH_FETCH_MS = 1000 ms for each peer's proposal, so k's leader can still be collecting
// when k+1's leader starts at the next cutoff; neither sees the other's set (no seat has signed k yet), and both hand their sets out at about
// the same time. #signGuard lets a seat sign k+1 while k is ABSENT there, and refuses k once it holds k+1 ("it signs no batch below one it
// holds"); a seat that got k first refuses k+1 ("batch k is not decided"). Seats that got k first: k's leader + three (4 signatures); seats
// that got k+1 first: k+1's leader + two (3 signatures). Then:
//   - k: the three k+1 signers cannot sign it late (#lateSign -> accept -> #signGuard: they hold k+1 above it) - they decline: 3 declines,
//     a void needs needed = 5; 4 signatures, a certificate needs 5.
//   - k+1: the four k signers cannot sign it (k pending below) - they decline: 4 declines < 5; 3 signatures < 5.
// No later leader can decide k (lead() refuses "batch k is still undecided"), so no batch is ever certified again, the settlement and every
// order's return door wait (pending), and every lock waits for its expiry. Path: real seats, real POST /batch, real lead() of later leaders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, proposalsFor } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-sm1m5', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `sm1m5${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 sm1 market 5: two overlapping leads (k and k+1) split the seats; both batches must still be decided', { timeout: 170000 }, async () => {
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
    return { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)), reports: proposalsFor(w, k, ids) };
  };
  const post = async (d, rec) => { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) }); return `${r.status} ${(await r.text()).slice(0, 90)}`; };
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
    const recK = setOf(k, Lk, [toHex(R.eid)]);
    const recK1 = setOf(k + 1, L1, [toHex(S.eid)]);
    const got = {};
    for (const d of firstK) got[`k@${w.nodes.indexOf(d)}`] = await post(d, recK);
    for (const d of firstK1) got[`k1@${w.nodes.indexOf(d)}`] = await post(d, recK1);
    // the other set reaches each seat a moment later: refused by #signGuard
    for (const d of firstK) got[`k1late@${w.nodes.indexOf(d)}`] = await post(d, recK1);
    for (const d of firstK1) got[`klate@${w.nodes.indexOf(d)}`] = await post(d, recK);
    // every seat leads its batches for the next three turns of the committee: k and k+1 must be decided by one of them
    const leads = [];
    for (let j = k + 2; j <= k + 23; j++) {
      await untilCutoff(j);
      const g = await leaderOf(j).orderBook.lead(w.rid, j).catch((e) => ({ ok: false, why: e.message }));
      leads.push(`${g.ok} ${(g.why || '').replace(/\d{6,}/g, 'K').slice(0, 120)}`);
      if (w.nodes.every((d) => ['CERTIFIED', 'VOID'].includes(d.orderBook.batchState(w.rid, k)) && ['CERTIFIED', 'VOID'].includes(d.orderBook.batchState(w.rid, k + 1)))) break;
    }
    const states = w.nodes.map((d) => `${d.orderBook.batchState(w.rid, k)}/${d.orderBook.batchState(w.rid, k + 1)}`);
    const standingR = Lk.orderBook.standing(w.rid, R.eid);
    console.log('  MEASURED sm1-market-5:', JSON.stringify({ k, posts: got, states, standingR, leads: [...new Set(leads)] }, null, 1));
    assert.ok(w.nodes.every((d) => ['CERTIFIED', 'VOID'].includes(d.orderBook.batchState(w.rid, k))),
      `batch k is still undecided at some of the seven (all up) after three turns of leaders: ${states.join(', ')} - the book is frozen for good`);
  } finally { await w.close(); }
});
