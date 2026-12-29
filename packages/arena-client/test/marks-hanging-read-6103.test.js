// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6103: a home seat that takes connections and answers no read must not hold back the run's first mark. (Taken from Next Block 19's marks-hanging-seat test; its #7676 cases need that version's client.)
// NB_CLIENT=<file> another build; NB_TABLE=1 only prints.
import { test } from 'node:test'; import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
import { Clock, World, play } from './seven-seats-sim.js';
const { Client } = process.env.NB_CLIENT ? createRequire(import.meta.url)(process.env.NB_CLIENT) : await import('../src/client.js'), TABLE = !!process.env.NB_TABLE;
const clock = new Clock(); clock.install(); const tab = new Map();
globalThis.sessionStorage = { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: (k) => tab.delete(k), key: (i) => [...tab.keys()][i], get length() { return tab.size; } };
test('#6103 the home seat\'s socket goes before the first batch and is back at once, but its reads hang: the other seats have the first mark in time, one chain, and the run counts', async () => {
  for (const at of [-200, 60, 300]) {
    tab.clear(); clock.q = []; const w = new World(clock, { transcriptAfter: 45000 }), c = w.client(Client, 0); await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 2000)]); w.start = clock.t + 1000;
    c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks }); clock.at(1000 + at, () => { for (const s of [...w.socks]) if (s.seat.i === 0) s.cut(); }); await clock.run(w.start);
    await play(clock, w, c, { end: 1800, tail: 60000 }); const first = w.seats.map((s) => (s.marks[0] ? [s.marks[0].c.tick, s.marks[0].at - w.start] : null)); console.log(`  FACTS cut at ${at} ms: the first mark at each seat [tick, ms] ${JSON.stringify(first)}, the end mark at ${w.holders(1800).length}`);
    assert.equal(await w.fork(), null); assert.equal(w.batchFork(), null); if (!TABLE) { assert.ok(first.filter((x) => x && x[0] <= 900 && x[1] <= 15000).length >= 5); assert.ok(w.holders(1800).length >= 5); } c.close(); await clock.run(clock.t + 1000);
  }
});
