// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5950: A CLOSED ROUND PAST G ASKS NOBODY FOR A LAPSED BATCH. A batch one seat signed and nobody certified or voided stays in
// market_batches (a lapse is never a void, #4123), so pending() names it for good. lead() asked every seat for its proposal and sent a void
// ask for it at every batch of the closed round - every 500 ms, for weeks: on the test seats ~1,000 GET /batch-proposal and ~1,000
// POST /batch-void-ask a minute per seat, for rounds 57 days closed. Past the round's G a certificate of a lapsed batch is not taken any more
// (#5245), so nothing such an ask could answer moves the book: the leader asks nobody, as for a closed round with nothing pending (#576).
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
import { bookBatchId, YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { G_AFTER_FINAL_MS } from '../src/round-g.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5950', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;

test('#5950: a closed round past G whose only pending batch lapsed asks no seat at its leader\'s batches', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  try {
    // one order, and batch k = {Y} signed by its leader alone: k stays SIGNED there, never certified nor void
    const Y = await lockAndPlay(w, { ...LOSER, name: 'c5950', key: b32(0xd1), worldSecret: b32(0) }, { noMarks: true, pick: YES, order: { price: 50_000n } });
    const k = Math.floor(testNow() / B) + 1;
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const L = leaderOf(k);
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(Y.eid)] });
    const rec = { k: String(k), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) };
    const r = await fetch(`http://127.0.0.1:${L.port}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) });
    const t = await r.text();
    assert.ok(r.ok && JSON.parse(t).ok === true, `${r.status} ${t}`);
    assert.equal(L.orderBook.batchState(w.rid, k), 'SIGNED');
    // past the round's G: k has lapsed, the round is closed
    skipTo(Number(windowsOf(w.c).finalAfterMs + G_AFTER_FINAL_MS) + 60000);
    assert.ok(L.orderBook.lapsed(k));
    assert.deepEqual(L.orderBook.pending(w.rid), [k], 'the lapsed batch is still pending here');
    let kc = Math.floor(testNow() / B) + 1;
    while (leaderOf(kc) !== L) kc++;
    const was = L.orderBook.fetcher; let asked = 0;
    L.orderBook.fetcher = async (u, o) => { asked += 1; return was(u, o); };
    const got = await L.orderBook.lead(w.rid, kc);
    L.orderBook.fetcher = was;
    assert.equal(asked, 0, `the leader of batch ${kc} asked its peers ${asked} time(s) for a closed round past G: ${JSON.stringify(got).slice(0, 200)}`);
    assert.deepEqual(got, { ok: true, empty: true, decided: [] });
    assert.deepEqual(L.orderBook.pending(w.rid), [k], 'the lapsed batch is kept as it was (a lapse is never a void)');
  } finally { await w.close(); }
});
