// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6654: THE FORCED GC STOPPED THE SEAT IN THE MIDDLE OF A PAID RUN. Measured 2026-12-23 in seven seats' logs: 0.9 to 6.7 s, mostly about 2 s, once
// an hour, whoever was playing. Ruled: it runs only while nobody is in a paid round whose run or close is under way here and no table closes within 15 s;
// it looks again about every minute, and after three hours it runs all the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openStore } from '../src/store.js';
import { createMemoryRelease, playersInTheWay, LOOK_AGAIN_MS, WAIT_MOST_MS, SPREAD_MS } from '../src/memory-release.js';

const S = 1000, MIN = 60 * S, T = 1798012800000;
const at = (ms, o) => playersInTheWay({ rounds: [], ...o }, T + ms);

test('#6654 a paid round with a player keeps it off from just before the start until its close is worked through', () => {
  const run = { rounds: [{ id: 'aaaaaaaa', inRun: { fromMs: T, toMs: T + 157 * S }, closes: [] }] };
  assert.equal(at(-16 * S, run), null, 'joined, the start still away');
  assert.match(at(-15 * S, run), /a player is in paid round aaaaaaaa/);
  assert.match(at(80 * S, run), /paid round/);
  assert.match(at((157 + 89) * S, run), /paid round/, 'closed, the results are signed now');
  assert.equal(at((157 + 90) * S, run), null);
});

test('#6654 a table or a market that closes within 15 s keeps it off', () => {
  const table = { rounds: [{ id: 'bbbbbbbb', inRun: null, closes: [T + 80 * S, T + 95 * S] }] };
  assert.equal(at(64 * S, table), null); assert.match(at(65 * S, table), /round bbbbbbbb closes/); assert.match(at(81 * S, table), /closes/, 'its second close');
  assert.match(at(95 * S, table), /closes/); assert.equal(at(96 * S, table), null);
});

test('#6654 a handout under a minute old keeps it off: the lock and the entry follow it', () => {
  assert.equal(at(59 * S, { lastHandoutMs: T }), 'an order is being placed'); assert.equal(at(60 * S, { lastHandoutMs: T }), null);
  assert.equal(at(0, { lastHandoutMs: null }), null);
});

function seat(busy, random = () => 0) {
  let t = T; const timers = [], gcs = [], lines = [];
  const m = createMemoryRelease({ busy: () => busy(t), now: () => t, steady: () => t, random, afterMs: 0, rss: () => 0, log: (l) => lines.push(l), collect: async () => { gcs.push(t); return 'test'; },
    setTimer: (fn, ms) => { const h = { at: t + ms, fn, live: true }; timers.push(h); return h; }, clearTimer: (h) => { h.live = false; } });
  const advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      const due = timers.filter((h) => h.live && h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false; t = due.at; due.fn();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    }
    t = end;
  };
  return { m, gcs, lines, advance };
}

test('#6654 it waits, looks again, and runs once nobody is in the way; the line says how long it waited', async () => {
  const s = seat((t) => (t < T + 12 * MIN ? 'a player is in paid round aaaaaaaa' : null));
  s.m.startDone(); await s.advance(11 * MIN);
  assert.equal(s.gcs.length, 0);
  await s.advance(3 * MIN);
  assert.equal(s.gcs.length, 1); assert.ok(s.gcs[0] >= T + 12 * MIN && s.gcs[0] < T + 12 * MIN + LOOK_AGAIN_MS);
  assert.match(s.lines[0], /^\[memory\] major GC \(start done, test\): .* paused \d+ ms, waited \d+ min \(a player is in paid round aaaaaaaa\)$/);
  await s.advance(60 * MIN); assert.equal(s.gcs.length, 2, 'the hourly one goes on from there');
  s.m.close();
});

test('#6654 seats that waited for the same player do not run together: a wait by chance, and a look again before it runs', async () => {
  const free = (t) => (t < T + 12 * MIN ? 'a player is in paid round aaaaaaaa' : null), when = [];
  for (const x of [0, 0.25, 0.5, 0.999]) { const s = seat(free, () => x); s.m.startDone(); await s.advance(30 * MIN); assert.equal(s.gcs.length, 1); when.push(s.gcs[0]); }
  assert.ok(when.every((w, i) => !i || w - when[i - 1] >= SPREAD_MS / 4 - 1000), String(when.map((w) => (w - T) / S)));
  // somebody comes in while it waits by chance: it waits for him too
  const s = seat((t) => (t < T + 12 * MIN || (t > T + 15 * MIN && t < T + 25 * MIN) ? 'somebody' : null), () => 0.5);
  s.m.startDone(); await s.advance(45 * MIN);
  assert.equal(s.gcs.length, 1); assert.ok(s.gcs[0] >= T + 25 * MIN);
  // nobody was in the way at all: no wait
  const n = seat(() => null, () => 0.9); n.m.startDone(); await n.advance(5 * MIN); assert.equal(n.gcs.length, 1); assert.doesNotMatch(n.lines[0], /waited/);
});

test('#6654 after three hours it runs all the same, also when nobody can say who plays; closed, it never runs', async () => {
  const s = seat(() => { throw new Error('no table'); });
  s.m.startDone(); await s.advance(5 * MIN + WAIT_MOST_MS - 1);
  assert.equal(s.gcs.length, 0);
  await s.advance(LOOK_AGAIN_MS);
  assert.equal(s.gcs.length, 1); assert.match(s.lines[0], /waited 18\d min and ran all the same \(not known: no table\)$/);
  const c = seat(() => 'somebody'); const p = c.m.startDone(); await c.advance(20 * MIN); c.m.close(); await c.advance(10 * WAIT_MOST_MS);
  assert.equal(c.gcs.length, 0); assert.ok(p);
});

test('#6654 tables close at the same second of every minute: the looks do not keep meeting them', () => {
  const closing = (ms) => { const s = Math.floor(ms / S) % 60; return s >= 5 && s <= 35; };   // entry close at :20, the seat's close at :35
  for (let from = 0; from < 60; from++) assert.ok(Array.from({ length: 6 }, (_, i) => from * S + i * LOOK_AGAIN_MS).some((ms) => !closing(ms)), `a look begun at second ${from}`);
});

test('#6654 the seat gives main.js its own knowledge of who plays', () => {
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  assert.match(read('main.js'), /createMemoryRelease\(\{ busy: \(\) => whoIsIn\(\) \}\)/);
  assert.match(read('main.js'), /whoIsIn = node\.paidPlayersInTheWay;/);
  assert.match(read('server.js'), /orderBook, dayLevels, paidPlayersInTheWay,/);
});

test('#6654 the look reads the entries by their join time and the newest handout alone, never a whole table', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), look = src.slice(src.indexOf('const paidPlayersInTheWay = '), src.indexOf('let packing = null;'));
  const db = openStore(), plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill(0)).map((r) => r.detail).join('; ');
  const asked = [...look.matchAll(/prepare\('([^']+)'\)/g)].map((m) => m[1]);
  assert.equal(asked.length, 2);
  assert.match(plan(asked[0]), /SEARCH e USING INDEX entries_by_joined/); assert.match(asked[1], /ORDER BY rowid DESC LIMIT 1/);
});
