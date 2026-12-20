// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5953: the seat's memory-reducing GC runs once when its start is over (5 min after the signal) and again every 60 min, never twice inside 30 min,
// and serve() tells main.js when the start is over (after the start's walk, the settlement recovery and the 120 s backfill).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryRelease, collectGarbage } from '../src/memory-release.js';

const MIN = 60000;
function clock() {
  let t = 1_000_000; const timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn, live: true }; timers.push(h); return h; },
    clearTimer: (h) => { if (h) h.live = false; },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((h) => h.live && h.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        due.live = false; t = due.at; due.fn();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
      t = end;
    },
  };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('one GC at start done, the next 60 min later, none twice inside 30 min', async () => {
  const c = clock(); const gcs = []; const lines = [];
  const m = createMemoryRelease({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, afterMs: 1000,
    collect: async () => { gcs.push(c.now()); return 'test'; }, rss: () => 1800 * 1048576, log: (l) => lines.push(l) });
  assert.equal(gcs.length, 0, 'nothing before the start is over');
  const first = m.startDone();
  await c.advance(4 * MIN); await flush();
  assert.equal(gcs.length, 0, 'not inside the start\'s last peak: 5 min after the signal');
  await c.advance(1 * MIN); await first; await flush();
  assert.equal(gcs.length, 1, 'one GC when the start is over');
  m.startDone(); await flush();
  assert.equal(gcs.length, 1, 'a second start-done runs none');
  const r = await m.release('asked'); await flush();
  assert.equal(r.ran, false); assert.equal(gcs.length, 1, 'not twice inside 30 min');
  await c.advance(29 * MIN);
  assert.equal((await m.release('asked')).ran, false, 'still under 30 min');
  await c.advance(31 * MIN); await flush();
  assert.equal(gcs.length, 2, 'the hourly one at 60 min');
  assert.equal(gcs[1] - gcs[0], 60 * MIN);
  await c.advance(60 * MIN); await flush();
  assert.equal(gcs.length, 3, 'and every hour after');
  assert.ok(lines.some((l) => /^\[memory\] major GC \(start done, test\): rss 1800 -> 1800 MB, paused \d+ ms$/.test(l)), lines.join('\n'));
  m.close(); await c.advance(120 * MIN); await flush();
  assert.equal(gcs.length, 3, 'none after close');
});

test('a seat closed before the start GC runs none', async () => {
  const c = clock(); const gcs = [];
  const m = createMemoryRelease({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, collect: async () => { gcs.push(c.now()); return 't'; }, rss: () => 0, log: () => {} });
  m.startDone(); await c.advance(2 * MIN); m.close(); await c.advance(200 * MIN); await flush();
  assert.equal(gcs.length, 0);
});

test('a GC asked 30 min or more after the last runs; the hourly one is then skipped if under 30 min after it', async () => {
  const c = clock(); const gcs = [];
  const m = createMemoryRelease({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, collect: async () => { gcs.push(c.now()); return 't'; }, rss: () => 0, log: () => {} });
  const first = m.startDone(); await c.advance(5 * MIN); await first;
  await c.advance(40 * MIN);
  assert.equal((await m.release('asked')).ran, true);
  await c.advance(20 * MIN); await flush();   // the hourly tick at 60 min: 20 min after the asked one
  assert.equal(gcs.length, 2, 'the hourly one 20 min after another is skipped');
  await c.advance(60 * MIN); await flush();
  assert.equal(gcs.length, 3);
  m.close();
});

test('a failed GC is logged, and the seat goes on', async () => {
  const c = clock(); const lines = [];
  const m = createMemoryRelease({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, collect: async () => { throw new Error('none here'); }, log: (l) => lines.push(l) });
  const p = m.startDone(); await c.advance(5 * MIN);
  const r = await p;
  assert.equal(r.ran, false);
  assert.ok(lines.some((l) => l.includes('[memory] no GC (start done): none here')));
  m.close();
});

test('the real in-process GC runs without --expose-gc', async () => {
  assert.equal(typeof globalThis.gc, 'undefined');
  assert.equal(await collectGarbage(), 'inspector');
});

test('serve() tells onStartDone after the start\'s backfill, and main.js gives it the memory release', () => {
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /onStartDone = null \} = \{\}\) \{/);
  const at = server.indexOf('const donationBackfillTimer = setTimeout(');
  const body = server.slice(at, server.indexOf('}, 120000);', at));
  assert.match(body, /\.then\(startDone\)/);
  assert.match(body, /recoveringSettlements\.then\(startDone, startDone\)/);
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /options\.onStartDone = \(\) => \{ memoryRelease\.startDone\(\); \}/);
  assert.ok(main.indexOf('options.onStartDone') < main.indexOf('const node = await startNode('));
});
