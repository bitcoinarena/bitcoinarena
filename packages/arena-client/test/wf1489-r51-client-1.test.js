// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r51 client-1: the #3308 key confirmation (season-view.js confirmRows) looks a row up in every seat's board BY ITS NAME, and
// names are not unique (a player's lobby name is its own choice; season.js keeps whatever name the player's latest round carried).
// A second key that takes a victim's name and ranks above it (net higher - two keys of one player playing each other cost only fees)
// is the first row with that name in EVERY honest seat's board, so confirmRows "confirms" the attacker's key for the victim's row and
// rewrites the victim's row to it. No seat lies: all seats send the true board. The page's zap button pays r.player (index.html onZap ->
// zapPlayer), so every zap to the victim's row - its rank, its rounds, its net - pays the attacker's key.
// SAFE: a row a seat sent keeps its own key (or is marked keyUnconfirmed) when every seat names that same key for that row; a key is
// never moved onto a row from another row that only shares its name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSeason, confirmRows } from '../src/season-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const VICTIM = key(0x5a), COPYCAT = key(0xee);
const rows = () => [
  { rank: 1, player: COPYCAT, name: 'Satoshi', rounds: 3, wins: 3, netMsat: '2000000', bestScore: 100 },
  { rank: 2, player: VICTIM, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 8304450 },
];
const board = () => ({ node: key(0x01), game: { name: 'nextblock', ids: [key(0x0a)] }, days: 7, rows: rows(),
  rounds: 43, leftOut: 0, scope: 'network', agree: 3, seats: { asked: 3, answered: 3 } });

test('confirmRows keeps the victim\'s own key on its row when another key ranked above copies its name (all seats honest)', () => {
  const views = ['https://a.example', 'https://b.example', 'https://c.example'].map((seat) => ({ ok: true, rows: rows(), seat }));
  const out = confirmRows(views, (v) => v.seat);
  const second = out.rows[1];
  assert.ok(second.player === VICTIM || second.keyUnconfirmed === true,
    `the rank 2 row (40 rounds, every seat names ${VICTIM.slice(0, 8)}…) now pays ${second.player.slice(0, 8)}… - the key of the rank 1 row that only shares its name`);
});

test('fetchSeason over three honest seats: a zap to the victim\'s row never pays the copycat', async () => {
  const seats = ['https://a.example', 'https://b.example', 'https://c.example'];
  const fetch = async () => new Response(JSON.stringify(board()), { status: 200, headers: { 'content-type': 'application/json' } });
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 3 });
  assert.ok(v.ok, v.why);
  const victimRow = v.rows.find((r) => r.rank === 2);
  // index.html onZap: keyUnconfirmed refuses the zap, else ARENA_ZAP.open({ recipient: r.player })
  const pays = victimRow.keyUnconfirmed ? null : victimRow.player;
  assert.ok(pays === null || pays === VICTIM,
    `a zap to the rank 2 "Satoshi" row (40 rounds, 30 wins) pays ${String(pays).slice(0, 8)}…, not the key all three seats name for it (${VICTIM.slice(0, 8)}…)`);
});
