// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-seat-faucet-1 (site Worker GET /api/season, role: ONE of the three season seats). When the two honest seats' network
// boards differ (they merge the network at different moments, so an active player's rounds drift by one), agreedBoard falls back to "each
// row two seats list the same way" - counted per row, never per player. The bad seat lists BOTH honest versions of a player's row, so each
// is "listed by two seats" and the served board names that player twice (two rank-1 rows, rounds counted twice in /api/testers).
// Safe: a player appears at most once on the served board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../src/website/worker.js';

test('q90-seat-faucet-1: one season seat cannot make the website board list one player twice', async () => {
  const P = 'c3'.repeat(32), Q = 'd4'.repeat(32);
  const base = { scope: 'network', days: 7, game: { name: 'nextblock' }, leftOut: 0, agree: 3 };
  const h2 = { ...base, node: 'bb', rows: [{ rank: 1, player: P, name: 'top', rounds: 12, wins: 4, netMsat: '900' }, { rank: 2, player: Q, name: 'two', rounds: 5, wins: 1, netMsat: '10' }] };
  const h3 = { ...base, node: 'cc', rows: [{ rank: 1, player: P, name: 'top', rounds: 13, wins: 4, netMsat: '950' }, { rank: 2, player: Q, name: 'two', rounds: 5, wins: 1, netMsat: '10' }] };
  // guardian-1: copies both honest versions of P's row (public answers of the other two seats)
  const bad = { ...base, node: 'aa', rows: [h2.rows[0], h3.rows[0], h2.rows[1]] };
  const by = { 'guardian-1': bad, 'guardian-2': h2, 'guardian-3': h3 };
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(JSON.stringify(by[/guardian-\d/.exec(String(url))[0]]));
  const env = { CHAIN: { get: async () => null, put: async () => {} }, ASSETS: { fetch: async () => new Response('x') } };
  let body;
  try { body = await (await worker.fetch(new Request('https://bitcoinarena.io/api/season?game=nextblock&days=7'), env, { waitUntil: () => {} })).json(); }
  finally { globalThis.fetch = real; }
  const rows = (body && body.season && body.season.rows) || [];
  const ofP = rows.filter((r) => r.player === P);
  console.log('  MEASURED served rows:', JSON.stringify(rows.map((r) => [r.rank, r.player.slice(0, 4), r.rounds])));
  console.log(`  MEASURED rows of player ${P.slice(0, 8)}: ${ofP.length}, rounds summed ${ofP.reduce((t, r) => t + r.rounds, 0)}`);
  assert.ok(ofP.length <= 1, `one seat made the board list player ${P.slice(0, 8)} ${ofP.length} times (rounds ${ofP.map((r) => r.rounds).join(' + ')})`);
});
