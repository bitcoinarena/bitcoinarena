// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4216 on 2.0 (comment 12694): ONE SEAT'S BAD PROPOSAL DOES NOT BLOCK A BATCH. Under ruling #4361 (b) a batch record carries the
// signed proposals it was built from and every seat refuses a record whose carried proposal does not verify. The leader carried every answer
// to GET /batch-proposal unchecked, so one faulty seat M answering with a proposal whose signature does not verify (or another seat's
// proposal, counted twice) made every honest leader's batch refused at all seven seats - ABSENT everywhere, at every batch M answered.
// Safe behaviour asserted here: the honest leader drops M's bad answer, and its batch is certified by the six honest seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-4216', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `p4216${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });

test('#4216 one seat answering a proposal that does not verify, or another seat\'s, does not block an honest leader\'s batch - seven seats', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const M = w.nodes[3];
  const honest = w.nodes.filter((d) => d !== M);
  const own = M.orderBook.proposal.bind(M.orderBook);
  // the next batch an honest seat leads, far enough ahead to place the orders before its cutoff
  const nextHonest = () => { let k = Math.floor(testNow() / B) + 1; while (leaderOf(k) === M) k += 1; return k; };
  const round = async (name, answer, pl) => {
    M.orderBook.proposal = (r, k) => answer(own(r, k), k);
    await lockAndPlay(w, player(pl), { noMarks: true, pick: YES, order: { price: 60000n } });
    await lockAndPlay(w, player(pl + 1), { noMarks: true, pick: NO, order: { price: 45000n } });
    const k = nextHonest();
    await untilCutoff(k);
    const g = await leaderOf(k).orderBook.lead(w.rid, k).catch((e) => ({ ok: false, why: e.message }));
    const states = w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
    return { name, k, leader: w.nodes.indexOf(leaderOf(k)), lead: `${g.ok} ${String(g.why || '').replace(/[0-9a-f]{16,}/g, '<id>').slice(0, 140)}`, states };
  };
  try {
    // 1. M's answer: its own proposal with the signature changed
    const flip = (s) => s.slice(0, -1) + (s.at(-1) === '0' ? '1' : '0');
    const r1 = await round('forged signature', (p) => ({ ...p, signature: flip(p.signature) }), 0);
    // 2. M's answer: another honest seat's own signed proposal (that seat counted twice, M's own missing)
    const other = honest[0];
    const r2 = await round('another seat\'s proposal', (p, k) => other.orderBook.proposal(w.rid, k), 2);
    console.log('  MEASURED #4216:', JSON.stringify([r1, r2], null, 1));
    for (const r of [r1, r2]) {
      const certified = r.states.filter((s) => s === 'CERTIFIED').length;
      assert.ok(certified >= w.needed, `${r.name}: batch ${r.k} led by honest seat ${r.leader} certified at ${certified} of 7 seats (${r.states.join(',')}; lead: ${r.lead})`);
      assert.ok(honest.every((d) => d.orderBook.batchState(w.rid, r.k) === 'CERTIFIED'), `${r.name}: an honest seat does not hold batch ${r.k} certified (${r.states.join(',')})`);
    }
  } finally { M.orderBook.proposal = own; await w.close(); }
});
