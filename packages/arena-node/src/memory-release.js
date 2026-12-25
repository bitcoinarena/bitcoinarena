// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// V8'S KEPT PAGES GIVEN BACK (kanban #5953, measured 2026-12-20 on a live-size copy of a seat under the live flags): a seat's start
// (the closed-round walk, the settlement recovery and the backfill after it) takes its V8 heap pages to ~1.2 GB resident while heapTotal
// stays ~550 MB. V8 keeps the pages it freed in its pool and gives them back only on a memory-reducing GC, which a busy seat never gets
// by itself: the copy stayed at 1.8 GB RSS from minute 2 to minute 10. One forced major GC took it to 1.07 GB (V8's own regions 1.2 GB ->
// 538 MB, 4,677 -> 1,947), and it settled near 1.2-1.3 GB afterwards. The live seats hold 5,300-6,600 such 256 KB pages each (1.3-1.6 GB),
// and a host of seven swapped ~20 GB: a 31 s hold "waiting for the machine" lost a Next Block entry at the start door (kanban #5968).
// So: ONE such GC when the start is over, then one every hour; never two inside 30 min. The start's GC waits 5 min after the start-done
// signal: on the soak copy (2026-12-20 09:13Z) the heap still peaked at 1.1 GB used inside the minute after the backfill, and a GC asked at
// the signal itself ran into that peak (rss 797 -> 1221 MB) and gave back nothing of it. Each holds the loop ~100-160 ms (measured 93-157 ms).
// The GC is asked in-process through node:inspector (HeapProfiler.collectGarbage: V8's low-memory GC, which also empties the pool; no flag
// needed), else through globalThis.gc when the process was started with --expose-gc.
import { performance } from 'node:perf_hooks';

const MB = (b) => Math.round(b / 1048576);

/** The process's own memory-reducing major GC; resolves once V8 has run it. Throws when neither way is there. */
export async function collectGarbage() {
  let inspector = null;
  try { inspector = await import('node:inspector'); } catch { inspector = null; }
  if (inspector && typeof inspector.Session === 'function') {
    const s = new inspector.Session();
    try {
      s.connect();
      await new Promise((ok, no) => s.post('HeapProfiler.collectGarbage', (e) => (e ? no(e) : ok())));
      return 'inspector';
    } catch (e) {
      if (typeof globalThis.gc !== 'function') throw e;
    } finally { try { s.disconnect(); } catch { /* not connected */ } }
  }
  if (typeof globalThis.gc === 'function') { globalThis.gc(); return 'gc'; }
  throw new Error('no way to ask V8 for a GC here (no inspector, no --expose-gc)');
}

/**
 * The seat's memory release: `startDone()` once the start is over runs one GC `startDelayMs` later and arms the hourly one; `release(why)` runs one now unless the
 * last one is under `minGapMs` old. The clock, the timers, the GC and the RSS read are injected for the tests.
 */
export function createMemoryRelease({ everyMs = 3600000, minGapMs = 1800000, startDelayMs = 300000, afterMs = 30000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  collect = collectGarbage, rss = () => process.memoryUsage.rss(), log = (l) => console.log(l), stopped = () => false } = {}) {
  let lastAtMs = null, started = false, timer = null, running = null, closed = false;
  const later = (fn, ms) => { const t = setTimer(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; };
  const release = async (why) => {
    if (closed || stopped()) return { ran: false, why: 'stopped' };
    if (running) return { ran: false, why: 'one running' };
    const at = now();
    if (lastAtMs !== null && at - lastAtMs < minGapMs) return { ran: false, why: `the last one ${Math.round((at - lastAtMs) / 1000)} s ago` };
    lastAtMs = at;
    const before = rss();
    const t0 = performance.now();
    running = (async () => {
      let how;
      try { how = await collect(); } catch (e) { log(`[memory] no GC (${why}): ${e.message}`); return { ran: false, why: e.message }; }
      const pauseMs = Math.round(performance.now() - t0);
      // V8 hands the pages back a few seconds after the GC (its unmapper thread; measured: RSS unchanged at once, down 655 MB 20 s later): the line is written 30 s after
      later(() => log(`[memory] major GC (${why}, ${how}): rss ${MB(before)} -> ${MB(rss())} MB, paused ${pauseMs} ms`), afterMs);
      return { ran: true, pauseMs, how };
    })().finally(() => { running = null; });
    return running;
  };
  const tick = () => { timer = null; if (closed || stopped()) return; release('hourly').finally(() => { if (!closed && !stopped()) timer = later(tick, everyMs); }); };
  return {
    release,
    startDone() {
      if (started || closed) return null;
      started = true;
      return new Promise((done) => {
        timer = later(() => {
          timer = null;
          if (closed || stopped()) return done({ ran: false, why: 'stopped' });
          const r = release('start done');
          timer = later(tick, everyMs);
          r.then(done, done);
        }, startDelayMs);
      });
    },
    close() { closed = true; if (timer) clearTimer(timer); timer = null; },
    lastAtMs: () => lastAtMs,
  };
}
