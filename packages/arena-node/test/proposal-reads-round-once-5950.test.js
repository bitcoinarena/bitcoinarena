// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5950: GET /BATCH-PROPOSAL READS ITS ROUND ONCE. A seat's CPU profile (2026-12-19) had OrderBook.proposal at 6.4-6.8 % of its busy
// main thread, round.get and the contract decode under it twice per answer (the entry close, then the events rule of version 40). One read
// serves both; the answer is the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5950p', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;

test('#5950: one GET /batch-proposal reads its round once, and answers as before', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  try {
    const Y = await lockAndPlay(w, { ...LOSER, name: 'p5950', key: b32(0xd2), worldSecret: b32(0) }, { noMarks: true, pick: YES, order: { price: 50_000n } });
    const d = w.nodes[0];
    const k = Math.floor(testNow() / B) + 4;   // a cutoff still ahead: the answer writes nothing
    const get = d.round.get.bind(d.round); let reads = 0;
    d.round.get = (id) => { reads += 1; return get(id); };
    const p = d.orderBook.proposal(w.rid, k);
    d.round.get = get;
    assert.deepEqual(p.orders, [toHex(Y.eid)], 'the order is proposed');
    assert.equal(p.k, String(k));
    // the time of one answer (logged for the card, not a bound)
    const N = 2000, t0 = process.hrtime.bigint();
    for (let i = 0; i < N; i++) d.orderBook.proposal(w.rid, k);
    console.log(`  #5950 proposal(): ${(Number(process.hrtime.bigint() - t0) / 1000 / N).toFixed(1)} us per answer (${N} answers, 1 order)`);
    assert.equal(reads, 1, `proposal() read the round ${reads} times`);
  } finally { await w.close(); }
});
