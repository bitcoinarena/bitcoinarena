// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5170: PRICE READINGS DROPPED UNDER LOAD. Measured 12-18 on the live seats: 400-1300 lines an hour per seat "this seat did not read
// every moment before the start, and fills none with an older price" (a tape refused), while the venue read itself failed for only 1-3
// moments an hour. The reading timer (#5155) ran on the seat's one thread: a tick holding the thread past a 5 s mark fired the timer only
// at the next mark, and the moment between was never read nor counted. The reads now run on a thread of their own (PriceFeed.startThread,
// price-reader-thread.js); a busy seat thread takes the readings off the channel afterwards, every moment kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as feed from '../src/price-feed.js';
import { readerLoop } from '../src/price-reader-thread.js';

const { PriceFeed } = feed;
const EVERY = 5000;
const grid = (ms) => Math.floor(ms / EVERY) * EVERY;
const stubRound = () => ({ identity: { secret: new Uint8Array(32).fill(7), pubkey: new Uint8Array(32) }, pubkey: new Uint8Array(32), get: () => null, openRounds: () => [] });
const READER = new URL('./fixtures/price-reader-5170/reader.mjs', import.meta.url).href;
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* the seat's thread held, as by a long tick */ } };
const until = async (f, ms = 15000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };

test('kanban #5170: a seat thread held past two marks loses no moment - the reader thread read them, and they are taken at once', { timeout: 60000 }, async () => {
  const lines = [];
  // A: the reader thread (the fix); B: the reading timer on the seat's thread (as before), the same stand-in venue
  const { readPrice } = await import(READER);
  const a = new PriceFeed(stubRound(), { readPrice, log: (l) => lines.push(`A ${l}`) });
  const b = new PriceFeed(stubRound(), { readPrice, log: (l) => lines.push(`B ${l}`) });
  assert.equal(a.startThread({ readerUrl: READER }), true, 'the reader thread starts');
  const stopB = b.run({ report: () => {} });
  try {
    // both read a first moment
    await until(() => { a.ownAt(Date.now()); return a.readings.size > 0 && b.readings.size > 0; });
    // align the hold to just after a read: it covers the next two marks whole
    await new Promise((r) => setTimeout(r, EVERY - (Date.now() % EVERY) + 400));
    const from = Date.now();
    busy(11000);
    const to = Date.now();
    const marks = []; for (let m = grid(from) + EVERY; m + 1000 < to; m += EVERY) marks.push(m);
    assert.ok(marks.length >= 2, `the hold covered ${marks.length} marks`);
    // taken synchronously, before the seat's thread yields once (ownAt drains the channel)
    for (const m of marks) assert.notEqual(a.ownAt(m), null, `A holds its reading of ${new Date(m).toISOString()} at once`);
    // the timer on the seat's thread had no chance at those moments: they are lost for good (the old way)
    await new Promise((r) => setTimeout(r, 1500));
    const lostB = marks.filter((m) => !b.readings.has(m));
    assert.ok(lostB.length >= 1, `B (the old way) lost ${lostB.length} of ${marks.length} moments`);
    assert.deepEqual(marks.filter((m) => !a.readings.has(m)), [], 'A lost none');
    // and B says so now (kanban #5170: a late timer is counted, not silent)
    await new Promise((r) => setTimeout(r, EVERY + 500));
    assert.ok(b.readMisses && (b.readMisses.n > 0 || lines.some((l) => /^B .*reading timer fired late/.test(l))), `B counted its late timer: ${lines.join(' | ')}`);
  } finally { stopB(); a.stopThread(); }
});

test('kanban #5170: a thread reading is judged as a read on the seat thread - a stale trade without bid and ask keeps nothing and is counted', () => {
  const lines = [];
  const t0 = 1791700000000 + 100;
  const f = new PriceFeed(stubRound(), { readPrice: async () => { throw new Error('the seat thread must not read'); }, now: () => t0, log: (l) => lines.push(l) });
  // a stand-in worker: the test posts on the thread's end of the real channel
  let threadPort = null;
  assert.equal(f.startThread({ makeWorker: (wd) => { threadPort = wd.port; return { on: () => {}, unref: () => {} }; } }), true);
  threadPort.postMessage({ at: 1791700000000, now: t0, got: { cents: 8297193, atMs: t0 - 50 }, failed: null });
  assert.equal(f.ownAt(1791700000000), 8297193, 'a fresh trade is the reading, taken synchronously');
  threadPort.postMessage({ at: 1791700005000, now: t0 + 5000, got: { cents: 8297000, atMs: t0 + 5000 - 9100 }, failed: null });
  threadPort.postMessage({ at: 1791700015000, now: t0 + 15000, got: null, failed: 'The operation was aborted due to timeout' });
  f.ownAt(1791700015000);
  assert.equal(f.readings.has(1791700005000), false, 'a 9.1 s old trade with no bid and ask is no reading');
  assert.equal(f.readings.has(1791700015000), false, 'a failed read is no reading');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], /no reading at .*the last trade was 9\.1 s old/);
  // the moment 1791700010000 never came from the thread: counted with the failed read after the line
  assert.equal(f.readMisses.n, 2);
  assert.match(f.readMisses.why, /the read failed: The operation was aborted due to timeout/);
  f.stopThread();
  threadPort.close();
});

test('kanban #5170: the reader loop sets the next mark before it reads - a read slower than a period pushes no mark', async () => {
  let t = 1791700000000 + 4000;
  const timers = [];
  const setTimer = (fn, ms) => { const x = { fn, at: t + ms }; timers.push(x); return x; };
  const posts = [];
  const slow = [];
  const stop = readerLoop({ clock: () => t, setTimer, clearTimer: () => {}, post: (m) => posts.push(m),
    readPrice: () => new Promise((r) => slow.push(r)) });
  const fire = async () => { const x = timers.shift(); t = x.at; await x.fn(); };
  // mark 1: its read hangs past the next mark
  const first = fire();
  assert.equal(timers.length, 1, 'the next mark is set before the read');
  assert.equal(timers[0].at, 1791700010100);
  const second = fire();   // the next mark comes while the first read still runs
  assert.equal(slow.length, 2, 'the next moment is read on time');
  slow[1](8297200); slow[0](8297100);
  await first; await second;
  assert.deepEqual(posts.map((p) => [p.at, p.got]), [[1791700010000, 8297200], [1791700005000, 8297100]]);
  stop();
});
