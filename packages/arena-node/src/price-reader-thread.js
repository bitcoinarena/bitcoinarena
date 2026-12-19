// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PRICE READER'S OWN THREAD (kanban #5170). Measured 12-18 on the live seats: 400-1300 lines an hour per seat "this seat did not read
// every moment before the start" - a tape refused - while the venue read itself failed for 1-3 moments an hour. The reading timer (#5155)
// ran on the seat's one thread: a tick that held it past a 5 s mark fired the timer only at the next mark, and the moment between was
// never read. Here the venue is read at every mark, on a thread that does nothing else; each read goes to the seat as
// { at, now, got, failed } - the moment, when the read began (the seat's clock), the venue's answer, why it failed - and the seat keeps it
// exactly as a read of its own (PriceFeed #take). Nothing is decided here: no reading is judged, signed or stored on this thread.
import { isMainThread, workerData } from 'node:worker_threads';
import { PRICE_SAMPLE_EVERY_MS as EVERY } from '../../arena-protocol/src/price-sample.js';

/** As price-feed.js: the read fires this long after each mark; a failed read is tried once more while this much of its period is left. */
const READ_AFTER_MARK_MS = 100;
const READ_RETRY_ROOM_MS = 300;
/** As price-feed.js READ_FIRST_TIMEOUT_MS (kanban #2780): the first ask gives up in time for a second inside the period. */
const READ_FIRST_TIMEOUT_MS = 2500;
const grid = (ms) => Math.floor(ms / EVERY) * EVERY;
const why = (e) => (e && e.message ? e.message : String(e));

/**
 * Reads the venue once at each 5 s mark and posts what it got. The next mark is set before the read starts, so a slow read never pushes
 * it. Returns stop().
 */
export function readerLoop({ readPrice, post, clock = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let stopped = false, last = null, t = null;
  const arm = () => { t = setTimer(tick, EVERY - (clock() % EVERY) + READ_AFTER_MARK_MS); };
  async function tick() {
    if (stopped) return;
    arm();
    const now = clock(), at = grid(now);
    if (at === last) return;
    last = at;
    let got = null, failed = null;
    try { got = await readPrice({ timeoutMs: READ_FIRST_TIMEOUT_MS }); } catch (e) { got = null; failed = why(e); }
    if (failed && clock() < at + EVERY - READ_RETRY_ROOM_MS) { try { got = await readPrice({ timeoutMs: at + EVERY - clock() }); failed = null; } catch (e) { got = null; failed = why(e); } }
    if (!stopped) post({ at, now, got: got && typeof got === 'object' ? { ...got } : got, failed });
  }
  arm();
  return () => { stopped = true; clearTimer(t); };
}

if (!isMainThread && workerData && workerData.blwpPriceReader) {
  const { port, offsetMs = 0, readerUrl = null } = workerData;
  // the reader: the venues' tickers as on the seat's thread (price-feed.js venueReading, kanban #5951), or a test's stand-in module
  const readPrice = readerUrl ? (await import(readerUrl)).readPrice : ((m) => (o) => m.venueReading(fetch, o))(await import('./price-feed.js'));
  readerLoop({ readPrice: (o) => readPrice(o), post: (m) => port.postMessage(m), clock: () => Date.now() + offsetMs });
}
