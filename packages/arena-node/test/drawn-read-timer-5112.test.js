// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5112: the drawn attestor's price read runs on its own timer - a pass that is still running does not stop the reads
// (live 2026-12-18: passes over 30 s left gaps over READ_GAP_MS in a seat's readings, windowRead failed, Up or Down rounds went VOID).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawnTimers, windowRead, READ_GAP_MS } from '../src/drawn-attestor.js';
import { UP_DOWN_AVERAGE_MS } from '../../arena-protocol/src/up-down.js';

/** Timers that tick only when the test says so. */
function manualTimers() {
  const ticks = [];
  return {
    ticks,
    setTimer: (fn) => { const t = { fn, cleared: false }; ticks.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    tick: async () => { for (const t of ticks) if (!t.cleared) t.fn(); await new Promise((r) => setImmediate(r)); },
  };
}

test('#5112 a pass still running does not stop the price reads', async () => {
  let reads = 0, passes = 0, release;
  const hanging = new Promise((r) => { release = r; });
  const attestor = { read: async () => { reads++; }, pass: async () => { passes++; await hanging; return []; } };
  const m = manualTimers();
  const timers = drawnTimers(attestor, { everyMs: 10000, setTimer: m.setTimer, clearTimer: m.clearTimer });
  for (let i = 0; i < 6; i++) await m.tick();   // 60 s with one pass hanging the whole time
  assert.equal(passes, 1, 'one pass in flight at a time');
  assert.equal(reads, 6, 'one read every tick while the pass hangs');
  release([]); await new Promise((r) => setImmediate(r));
  await m.tick();
  assert.equal(passes, 2, 'the next pass runs once the first is done');
  timers.stop();
  assert.ok(m.ticks.every((t) => t.cleared));
});

test('#5112 one read in flight at a time, a failing read logged and the next one taken', async () => {
  let reads = 0, release;
  const slow = new Promise((r) => { release = r; });
  const logs = [];
  const attestor = { read: async () => { reads++; if (reads === 1) await slow; if (reads === 2) throw new Error('venue down'); }, pass: async () => [] };
  const m = manualTimers();
  drawnTimers(attestor, { everyMs: 10000, log: (x) => logs.push(x), setTimer: m.setTimer, clearTimer: m.clearTimer });
  await m.tick(); await m.tick();
  assert.equal(reads, 1, 'a read still running is not piled on');
  release(); await new Promise((r) => setImmediate(r));
  await m.tick(); await m.tick();
  assert.equal(reads, 3);
  assert.ok(logs.some((l) => l.includes('[attest] read: venue down')));
});

test('#5112 the window rule is unchanged: a gap over READ_GAP_MS inside an average is not read', () => {
  const startMs = 10n * 60000n, endMs = 25n * 60000n, every = BigInt(READ_GAP_MS) / 3n;
  const full = [];
  for (let t = startMs - BigInt(UP_DOWN_AVERAGE_MS) - every; t <= endMs + every; t += every) full.push({ atMs: t, price: 100n });
  assert.equal(windowRead(full, { startMs, endMs }), true);
  const gap = full.filter((s) => !(s.atMs > endMs - 40000n && s.atMs < endMs - 5000n));
  assert.equal(windowRead(gap, { startMs, endMs }), false);
});
