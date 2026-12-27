// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// From the critic's second round (kanban #6083).
// A round its seats call VOID ends for the player soon after the close, also when too few of them say their time.
// Three of seven VOID words hold an honest one (two may lie), and an honest seat says VOID only from its own close + 5 s.
import { test, afterEach } from 'node:test'; import assert from 'node:assert/strict';
import { keptMoveReveal } from '../src/kept-move.js'; import { forgetRounds } from '../src/join.js'; import { rpsTable } from './rps-table-6083.js';
const open = []; afterEach(() => { for (const t of open.splice(0)) t.close(); });
const cases = [['four seats are gone, the other three say VOID', { 0: 'refused', 1: 'refused', 2: 'refused', 3: 'refused' }, () => false],
  ['all seven say VOID, no seat says its time', {}, () => true], ['all seven say VOID, only three say their time', {}, (i) => i > 2]];
let seed = 200;
for (const [name, dead, noTime] of cases) test(`a VOID round ends within 20 s of the close: ${name}`, { timeout: 60_000 }, async () => {
  forgetRounds(); const t = await rpsTable({ seed: seed++, closeInMs: 500, certifies: false, dead }); open.push(t);
  let stop = false; const never = () => new Promise(() => {});
  const fetcher = (u, i) => { if (stop) return never(); const x = new URL(String(u)); return x.pathname === '/identity' && noTime(t.seats.indexOf(x.origin)) ? Promise.resolve(new Response('no', { status: 404 })) : t.fetch(u, i); };
  const got = await Promise.race([keptMoveReveal({ ...t.revealArgs(), fetcher, sleep: (ms) => (stop ? never() : new Promise((ok) => setTimeout(ok, ms))) }), new Promise((ok) => setTimeout(() => ok('still waiting'), 20_500))]);
  stop = true;
  assert.equal(got.void, true, String(got)); assert.ok(Date.now() >= t.closeMs + 5000, 'not before the close + 5 s'); assert.equal(t.bodies.length, 0);
});
