// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER'S PASS AFTER A SEAT'S RESTART (kanban #6087). Beside order-handon-6087.test.js: together the two files run past one run's time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-locks', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 10_000n;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `o${n}`, key: b32(0x60 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

// A SEAT THAT IS RESTARTED (kanban #6087): the pass after the close lived in a timer only. Seat 0 alone holds A's locks, and its store is a file
const restartable = async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'arena-6087-')), 'seat.db');
  let first, opts;
  const serves = Array.from({ length: 7 }, (_, i) => (store, o) => {
    if (i) return serve(store, o);
    opts = o; first = openStore(file);
    return serve(first, o);
  });
  const w = await lockRound({ n: 7, stakeMsat: STAKE, round: ROUND, endMs: testNow() + 7200000, serves,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const A = await lockAndPlay(w, player(2), { noMarks: true, pick: YES, order: cents(40), only: [0] });
  await wait(6000);   // its entry is at every seat
  const full = async () => (await Promise.all(w.nodes.map((d) => fetch(`http://127.0.0.1:${d.port}/order-locks?entry=${toHex(A.eid)}`).then((r) => (r.status === 200 ? r.json() : null))))).filter((x) => x && x.stake && x.fee).length;
  const stop = async () => { await w.nodes[0].close(); try { first.close(); } catch { /* closed with the seat */ } };   // the old timers find no store
  const start = async () => {
    const d = await serve(openStore(file), opts);
    d.round.chainView = CLOCK.chainView();
    const there = w.nodes.slice(1).map((o) => `http://127.0.0.1:${o.port}`);
    d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
    w.nodes[0] = d;
  };
  return { w, A, full, stop, start };
};
const until = async (full, ms) => { const end = Date.now() + ms; let n = await full(); while (n < 5 && Date.now() < end) { await wait(500); n = await full(); } return n; };

test('#6087: after a restart of the only seat that holds an order\'s locks they still reach the seats', { timeout: 110000 }, async () => {
  const { w, full, stop, start } = await restartable();
  try {
    assert.equal(await full(), 1);
    await stop(); await start();
    skipTo(Number(w.c.entryCloseMs) + 100_000);   // past close + 30 s and the spread
    const n = await until(full, 40_000);
    assert.ok(n >= 5, `seats with both locks: ${n}`);
  } finally { await w.close(); }
});

test('#6087: a seat started 31 minutes after the close leaves the order alone until the same lock is posted again', { timeout: 110000 }, async () => {
  const { w, A, full, stop, start } = await restartable();
  try {
    const held = await (await fetch(`http://127.0.0.1:${w.nodes[0].port}/order-locks?entry=${toHex(A.eid)}`)).json();
    await stop();
    skipTo(Number(w.c.entryCloseMs) + 31 * 60_000);
    await start();
    await wait(15_000);
    assert.equal(await full(), 1, 'the start-up pass leaves a round out that closed more than 30 minutes ago');
    const again = await fetch(`http://127.0.0.1:${w.nodes[0].port}/fee-lock?entry=${toHex(A.eid)}`, { method: 'POST', body: JSON.stringify(held.fee) });
    assert.equal(again.status, 201);
    assert.match(await again.text(), /already verified here/);
    const n = await until(full, 30_000);
    assert.ok(n >= 5, `seats with both locks: ${n}`);
  } finally { await w.close(); }
});
