// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit 2026-11-28 entry r3 #1: GET /book-certificates answers a round's WHOLE certified book in one body (no page, no bound), and a seat's
// first read of a round (order-batch.js #syncOnce: no cursor yet - the background read at the close, the settlement's read, any read after a
// restart) takes each peer's answer through jsonUpTo(r, BODY_MOST = 8 MiB). The dust-sell flood the code base accepts since #2086 (one player's
// filled order, 16 never-crossing 1-msat sells at each of the 7 seats per 500 ms batch: 112 certified sells a batch, ~270 bytes each) passes
// 8 MiB of certified records in about 2.5 minutes. From then on every peer's answer is "more than 8 MiB", no seat hears the threshold, and
// sync() - which settlement.js #attestedPlan/#bookPlan needs ok before any plan - answers "not yet" for good: the book is never settled.
// The flood's certified records are written straight into every seat's store, as wf1489-v1-refute-41-s3-2 does (a certified record is only
// read back here, never re-verified); the size of each answer is exactly what the real signed sells would make.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { MAX_UNBATCHED_SELLS } from '../src/order-batch.js';
import { BODY_MOST } from '../src/body-read.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-audit-a9-3-1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500, SEATS = 7;
const FLOOD_MS = 150000;   // two and a half minutes of one order's dust sells

test('audit-entry-a9-3-1: one order\'s dust-sell flood makes every peer\'s GET /book-certificates answer exceed BODY_MOST, so no seat\'s book read hears the threshold', { timeout: 290000 }, async () => {
  const w = await lockRound({ n: SEATS, stakeMsat: 100_000_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  try {
    // the attacker's own two crossing orders (Up at 40c, Down at 60c): one filled position to sell from
    const z = await lockAndPlay(w, { ...LOSER, name: 'z', key: b32(0x81), worldSecret: b32(3) }, { noMarks: true, pick: YES, order: { price: 40000n } });
    const y = await lockAndPlay(w, { ...LOSER, name: 'y', key: b32(0xc1), worldSecret: b32(4) }, { noMarks: true, pick: NO, order: { price: 60000n } });
    const orders = [toHex(z.eid), toHex(y.eid)];
    const zh = toHex(z.eid);
    const FIXED = 'ab'.repeat(64);   // a sell's signature is 64 bytes whatever it signs: the answer's size is the real one
    const sell = (nonce) => ({ entry: zh, outcome: YES, price: '99000', sharesMsat: '1', nonce: String(nonce), signature: FIXED });
    const NB = Math.floor(FLOOD_MS / B);
    const k0 = 1;
    // every seat holds the same certified book (an honest committee), the reader included: nothing is missing anywhere
    for (const d of w.nodes) {
      const db = d.orderBook.db, R = Buffer.from(w.rid);
      const put = db.prepare('INSERT INTO market_batches (round_id, k, batch_id, record, own_sig, certificate, stored_ms) VALUES (?, ?, ?, ?, ?, ?, ?)');
      const putOrder = db.prepare("INSERT OR REPLACE INTO market_orders (order_id, round_id, body, received_ms, batch) VALUES (?, ?, '', ?, ?)");
      db.exec('BEGIN');
      for (const h of orders) putOrder.run(h, R, 0, k0);
      put.run(R, k0, String(k0).padStart(64, '0'), JSON.stringify({ k: String(k0), orders, cancels: [], sells: [], leader: '', leaderSig: '' }), null, '[]', 0);
      let n = 0;
      for (let k = k0 + 1; k <= k0 + NB; k++) {
        const sells = [];
        for (let i = 0; i < SEATS * MAX_UNBATCHED_SELLS; i++, n++) sells.push(sell(n));
        put.run(R, k, String(k).padStart(64, '0'), JSON.stringify({ k: String(k), orders: [], cancels: [], sells, leader: '', leaderSig: '' }), null, '[]', 0);
      }
      db.exec('COMMIT');
    }
    const base = (d) => `http://127.0.0.1:${d.port}`;
    const whole = await fetch(`${base(w.nodes[1])}/book-certificates?round=${toHex(w.rid)}`);
    const bytes = (await whole.arrayBuffer()).byteLength;
    const reader = w.nodes[0];
    const m = reader.orderBook.market(w.rid);
    // a first read of the round (no cursor): the background read at close + 2 batches, the settlement's, a read after a restart
    const got = await reader.orderBook.sync(w.rid, { force: true });
    console.log('  FACTS audit-entry-a9-3-1:', JSON.stringify({ batches: NB, sellsPerBatch: SEATS * MAX_UNBATCHED_SELLS, certifiedSells: NB * SEATS * MAX_UNBATCHED_SELLS,
      answerBytes: bytes, bodyMost: BODY_MOST, needed: m.needed, takesOrders: reader.orderBook.takesOrders(w.rid), sync: { ok: got.ok, heard: got.heard, why: String(got.why || '').slice(0, 300) } }));
    assert.equal(whole.status, 200);
    assert.equal(got.ok, true, `a seat that holds the whole certified book itself cannot read it from any peer - ${got.why} (each peer's GET /book-certificates answer is ${bytes} bytes against the ${BODY_MOST} a seat reads): the settlement refuses "not yet" for good`);
  } finally { await w.close?.(); }
});
