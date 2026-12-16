// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4639 (audit wf20 c0-collusion-nostr-1)
// wf1489 a20 c0-collusion-nostr-1: the #3308/#3589 leaderboard key confirmation (season-view.js confirmRows) takes a row's key once
// TWO seats name it ("two at least"), while the board itself counts a round only when 3 seats agree (agree: 3). Two colluding seats
// (below the season agreement and far below 5 of 7) answer GET /season at once with the same invented board: their own key under the
// leader's name "Satoshi". The honest seats build a cold network season in 22-50 s (season-view.js #3289 note), the page's race
// (index.html: race: 8, answerMs: 45000) closes SEASON_CONFIRM_MS (1.5 s) after the first answer - so only the two colluders' views
// are counted, their key is "confirmed", the row carries no keyUnconfirmed, and index.html onZap opens ARENA_ZAP with
// recipient: r.player - every zap to the leader pays the colluders' key.
// SAFE: two seats alone (fewer than the season's own agreement of 3) never confirm a row's key: the row is keyUnconfirmed (no zap) or
// carries the key the honest seats name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSeason } from '../src/season-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const VICTIM = key(0x5a), THIEF = key(0xee);
const board = (leader) => ({ node: key(0x01), game: { name: 'nextblock', ids: [key(0x0a)] }, days: 7,
  rows: [{ rank: 1, player: leader, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 8304450 }],
  rounds: 40, leftOut: 0, scope: 'network', agree: 3, seats: { asked: 6, answered: 6 } });

test('two colluding seats that answer first cannot confirm their own key under the leader\'s name', async () => {
  const seats = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://seat-${i}.example`);
  const evil = new Set(['seat-3.example', 'seat-6.example']);
  const fetch = async (url) => {
    const host = new URL(url).host;
    if (evil.has(host)) return new Response(JSON.stringify(board(THIEF)), { status: 200 });
    await new Promise((r) => setTimeout(r, 2500));   // an honest seat building its cold network season (22-50 s live)
    return new Response(JSON.stringify(board(VICTIM)), { status: 200 });
  };
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000 });
  assert.ok(v.ok, v.why);
  const row = v.rows[0];
  // index.html onZap: keyUnconfirmed refuses the zap, else ARENA_ZAP.open({ recipient: r.player })
  const pays = row.keyUnconfirmed ? null : row.player;
  assert.ok(pays === null || pays === VICTIM,
    `a zap to the leader "Satoshi" pays ${String(pays).slice(0, 8)}... - the key only the two colluding seats named, confirmed with no honest seat`);
});
