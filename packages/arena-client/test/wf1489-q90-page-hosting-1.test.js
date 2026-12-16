// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 page-hosting 1 (the player page against one malicious seat, P8 / P5): fetchGames takes a game's live counts as
// "the highest any seat says" (games.js: got.live.rounds = Math.max(..., Number(g.live.rounds) || 0)), unsigned and unbounded. One seat
// out of seven answering GET /games with live { rounds: 1e999, players: 1e999 } (JSON parses that to Infinity) sets the tile's
// "players" and "live rounds" chips for every player, and oneTilePerGame adds it into Rock Paper Scissors' summed tile. The same
// number decides, on the page (src/arena-ui/index.html liveHere), whether a link naming an old version opens that version or the newest:
// one seat claiming live rounds for an old version keeps every such link on a version no seat runs rounds of (kanban #1132's "No
// window is open").
// Safe behaviour: one seat's unsigned live count does not set the tile - the counts stand only as far as more than one seat (or a
// majority of those that answered) back them, and they are finite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchGames, oneTilePerGame } from '../src/games.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#1489-q90-page-hosting-1: one seat of seven sets a game tile\'s live rounds and players (and the old-version link rule)', async () => {
  const { ROCK_PAPER_SCISSORS: R } = await import('../../rock-paper-scissors/plugin/rock-paper-scissors.js');
  const rps = { id: toHex(R.gameId), name: R.name, title: R.title || R.name, icon: null, manifest: toHex(encodeManifest(R.manifest)) };
  const honest = JSON.stringify({ games: [{ ...rps, live: { rounds: 0, players: 0 } }] });
  // the liar's answer as raw JSON text: 1e999 is valid JSON and parses to Infinity
  const liar = `{"games":[${JSON.stringify(rps).slice(0, -1)},"live":{"rounds":1e999,"players":1e999}}]}`;
  const fetcher = async (url) => new Response(url === 'http://bad/games' ? liar : honest);
  const nodes = ['http://bad', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const got = await fetchGames({ nodes, fetcher });
  const game = got.games.find((g) => g.id === rps.id);
  const [tile] = oneTilePerGame(got.games);
  console.log(`seats listing it: ${game.nodes.length}; six say live {0,0}, one says 1e999; fetchGames live: ${JSON.stringify({ r: String(game.live.rounds), p: String(game.live.players) })}; tile live: ${String(tile.live.rounds)} rounds, ${String(tile.live.players)} players`);
  assert.ok(Number.isFinite(game.live.players) && Number.isFinite(game.live.rounds), 'one seat\'s 1e999 makes the tile say Infinity players / rounds');
  assert.equal(game.live.rounds, 0, 'one seat of seven decides the live rounds every page shows (and that an old version still has live rounds)');
  assert.equal(game.live.players, 0, 'one seat of seven decides the players every page shows');
});
