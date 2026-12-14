// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 page-hosting 2 (the player page against one malicious seat, P8): a pinned game's tile icon is settled by more than half of
// the seats agreeing on its PATH (kanban #2033), but its BYTES are loaded from one seat - "the first node, in the lobby's order, that named
// the agreed one" (games.js fetchGames: got.icon = `${from}/${icon}`). No hash pins the icon. One seat of seven that names the same path
// as the honest six, and sits first in the lobby's list, serves whatever image it wants as Rock Paper Scissors' tile on every page
// ("Refunds: send sats to ..."), the very thing #2033 kept the unsigned title from doing.
// Safe behaviour: the icon a tile shows does not come from one seat alone - it is the page's own for a pinned game, or pinned by hash, or
// taken only where a majority serve the same bytes; a liar first in the list does not pick the image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchGames } from '../src/games.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#1489-q90-page-hosting-2: one seat of seven, first in the lobby list, serves the bytes of a pinned game\'s icon', async () => {
  const { ROCK_PAPER_SCISSORS: R } = await import('../../rock-paper-scissors/plugin/rock-paper-scissors.js');
  const rps = { id: toHex(R.gameId), name: R.name, title: 'Rock Paper Scissors', icon: 'apps/rock-paper-scissors/icon.svg', manifest: toHex(encodeManifest(R.manifest)) };
  const body = JSON.stringify({ games: [rps] });
  const fetcher = async () => new Response(body);   // all seven name the same title and icon path
  const nodes = ['http://bad', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  // 2.0 (kanban #3967): a game is pinned (`known`) when the verified census lists it - seven nodes with every bond host it here
  const census = { entries: nodes.map((n, i) => ({ pubkey: String(i + 1).padStart(64, '0'), bondSats: 1000n, hostedGames: [rps.id] })) };
  const got = await fetchGames({ nodes, fetcher, census });
  const g = got.games.find((x) => x.id === rps.id);
  console.log(`known: ${g.known}; title: ${g.title}; icon loaded from: ${g.icon}`);
  assert.ok(g.known, 'precondition: the game is pinned by the page');
  assert.ok(!String(g.icon || '').startsWith('http://bad/'), 'the pinned game\'s icon bytes are loaded from the one seat first in the lobby list, unchecked');
});

// kanban #4156: the page's own copies are the brand files byte for byte
test('#4156 the pinned games\' icons in the page are brand/*.svg', async () => {
  const { readFileSync } = await import('node:fs');
  const { KNOWN_GAME_ICONS } = await import('../src/known-icons.js');
  const files = { nextblock: 'nextblock-icon', 'rock-paper-scissors': 'rps-icon', 'btc-updown-15m': 'updown-icon' };
  assert.deepEqual(Object.keys(KNOWN_GAME_ICONS).sort(), Object.keys(files).sort());
  for (const [name, f] of Object.entries(files)) {
    const bytes = readFileSync(new URL(`../brand/${f}.svg`, import.meta.url));
    assert.equal(KNOWN_GAME_ICONS[name], `data:image/svg+xml;base64,${bytes.toString('base64')}`, name);
  }
});
