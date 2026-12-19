// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2780: measured 2026-12-19 on the testnet seats, no Tick Tock round had a standing tape (12 rounds x 7 seats) and every seat logged
// "this seat did not read every moment before the start" hundreds of times an hour. The moments without a reading were all timed-out
// reads ("The operation was aborted due to timeout"), most right after the seat's thread was held 3-5 s; the venue itself answered in
// about 0.1 s. A failed read is asked once more only while 1 s of its 5 s period is left, but the read starts 100 ms after the mark and
// times out after 4 s - so a timed-out read always ended past that room and was never asked again. The first ask now gives up early
// enough to leave room for the second, and the second gets the rest of the period.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as pf from '../src/price-feed.js';
import { readerLoop } from '../src/price-reader-thread.js';

const { PriceFeed, READ_AFTER_MARK_MS } = pf;
const READ_FIRST_TIMEOUT_MS = pf.READ_FIRST_TIMEOUT_MS ?? 4000;
const EVERY = 5000;
const MARK = Date.UTC(2026, 11, 19, 2, 34, 25);

// a venue that does not answer the first ask: that ask takes its whole timeout (4 s when none is given, as the ticker's own) and fails
const venue = (clock) => {
  const asks = [];
  const readPrice = async (o) => {
    const timeoutMs = o && Number.isFinite(o.timeoutMs) ? o.timeoutMs : 4000;
    asks.push(timeoutMs);
    if (asks.length === 1) { clock.t += timeoutMs; throw new Error('The operation was aborted due to timeout'); }
    clock.t += 120;
    return { cents: 8_500_000, atMs: clock.t - 50 };
  };
  return { asks, readPrice };
};

test('#2780 a read that timed out is asked again in its period, on the seat thread', async () => {
  const clock = { t: MARK + READ_AFTER_MARK_MS };
  const v = venue(clock);
  const feed = new PriceFeed({}, { readPrice: v.readPrice, now: () => clock.t, log: () => {} });
  assert.equal(await feed.read(), 8_500_000, `the moment has no reading after one timed-out read (asks: ${v.asks.join(', ')})`);
  assert.equal(v.asks.length, 2);
  assert.ok(v.asks[0] <= READ_FIRST_TIMEOUT_MS, 'the first ask waits longer than its room');
  assert.ok(v.asks[1] > 0 && MARK + READ_AFTER_MARK_MS + v.asks[0] + v.asks[1] <= MARK + EVERY, 'the second ask runs past its period');
  assert.equal(feed.ownAt(MARK), 8_500_000, 'the reading is not the moment\'s');
});

test('#2780 a read that timed out is asked again in its period, on the reader thread', async () => {
  const clock = { t: MARK + READ_AFTER_MARK_MS };
  const v = venue(clock);
  const posted = [];
  let fire = null;
  const stop = readerLoop({ readPrice: v.readPrice, post: (m) => posted.push(m), clock: () => clock.t,
    setTimer: (f) => { fire = f; return 1; }, clearTimer: () => {} });
  const tick = fire;
  await tick();
  stop();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].failed, null, `the thread posted a failed read: ${posted[0].failed} (asks: ${v.asks.join(', ')})`);
  assert.equal(posted[0].got.cents, 8_500_000);
  assert.equal(posted[0].at, MARK);
});
