// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3080 (feedback #359): A CANCEL MADE IN ANOTHER SESSION. POST /cancel was the only answer that said "cancelled", so a page that read
// an order back from the seats (market-page.js restoreOrdersFromSeats) could not tell it had been cancelled elsewhere and showed Cancel again.
// GET /cancel?entry=<id> is the read: whether this seat holds the player's signed cancel (`held`, what POST /cancel answers 202 "inNextBatch"
// for) and whether a certified batch carried it (`cancelled`); for a plain pick both are its cancel, taken at once. Read-only, one entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { MARKET } from './plugins/market/index.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-3080', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `c${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('GET /cancel?entry: an order not cancelled, held for the next batch, cancelled by a certified batch; bad and unknown ids', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 3, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const read = (d, q) => fetch(`${base(d)}/cancel?${q}`).then(async (r) => ({ status: r.status, body: r.ok ? await r.json() : (await r.text()).trim() }));
  const batch = async () => {
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
    assert.equal(got.ok, true, got.why);
    return got;
  };
  try {
    const X = await order(1, YES, 40);
    const Y = await order(2, NO, 30);   // does not cross X: both rest
    // NOT CANCELLED: every seat says so, and names the round and that it is an order
    for (const d of w.nodes) {
      const r = await read(d, `entry=${toHex(X.eid)}`);
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.deepEqual(r.body, { entry: toHex(X.eid), round: toHex(w.rid), order: true, held: false, cancelled: false });
    }
    // THE PLAYER CANCELS X: held at every seat ("inNextBatch"), not cancelled yet - no batch carried it
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session);
    const told = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(X.eid)}`, { method: 'POST', body: sig }).then((r) => r.status)));
    assert.deepEqual([...new Set(told)], [202]);
    for (const d of w.nodes) {
      const r = await read(d, `entry=${toHex(X.eid)}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.held, true, 'the seat holds the player\'s cancel');
      assert.equal(r.body.cancelled, false, 'no certified batch carried it yet');
    }
    // A CERTIFIED BATCH CARRIES IT: cancelled at every seat; Y, never cancelled, still is not
    const got = await batch();
    assert.equal(got.certified, true);
    for (const d of w.nodes) {
      const x = await read(d, `entry=${toHex(X.eid)}`);
      assert.equal(x.status, 200);
      assert.equal(x.body.held, true);
      assert.equal(x.body.cancelled, true, 'a certified batch carried the cancel');
      assert.equal(typeof x.body.batch, 'number');
      const y = await read(d, `entry=${toHex(Y.eid)}`);
      assert.deepEqual([y.body.held, y.body.cancelled], [false, false]);
    }
    // BOUNDS: one 32-byte entry id, lower or upper case hex, nothing else; an entry the seat does not hold is 404
    const a = w.nodes[0];
    for (const q of ['', 'entry=', 'entry=zz', `entry=${toHex(X.eid).slice(2)}`, `entry=${toHex(X.eid)}00`, `entry=${toHex(X.eid).slice(1)}g`])
      assert.equal((await read(a, q)).status, 400, `GET /cancel?${q}`);
    assert.equal((await read(a, `entry=${toHex(X.eid).toUpperCase()}`)).body.cancelled, true);
    assert.equal((await read(a, `entry=${'ab'.repeat(32)}`)).status, 404);
    // READ-ONLY: asking stores nothing (no cancel, no event) for an order nobody cancelled
    const events = () => a.round.db.prepare('SELECT count(*) AS n FROM market_book_events').get().n;
    const before = events();
    for (let i = 0; i < 5; i++) await read(a, `entry=${toHex(Y.eid)}`);
    assert.equal(events(), before);
    assert.equal(a.round.cancelled(Y.eid), false);
  } finally { await w.close(); }
});

// A PLAIN MARKET PICK (no limit price) is cancelled at once (market_cancels): both `held` and `cancelled` say so
test('GET /cancel?entry: a plain market pick, before and after its player cancels it', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
  const w = await lockRound({ stakeMsat: 1_000_000n, round, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  try {
    const e = await lockAndPlay(w, player(10), { noMarks: true, pick: 1 });
    const read = (d) => fetch(`http://127.0.0.1:${d.port}/cancel?entry=${toHex(e.eid)}`).then((r) => r.json());
    assert.deepEqual(await read(w.a), { entry: toHex(e.eid), round: toHex(w.rid), order: false, held: false, cancelled: false });
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session);
    assert.equal((await fetch(`http://127.0.0.1:${w.a.port}/cancel?entry=${toHex(e.eid)}`, { method: 'POST', body: sig })).status, 201);
    assert.deepEqual(await read(w.a), { entry: toHex(e.eid), round: toHex(w.rid), order: false, held: true, cancelled: true });
  } finally { await w.close(); }
});
