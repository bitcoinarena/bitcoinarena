// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4573 (kanban #4573, was wf20-d0-game-client-1): the confirmation sheet of a hosted round (index.html confirmPage) names the game by `titleOf(g)` =
// g.info.title || g.title. `g.info` is the info object the FIRST seat handed in GET /games (games.js fetchGames keeps it "as handed",
// checkedGameInfo checks only description/website/lightning - the signed game info has no title at all). So one seat (or a game author
// hosting a seat) writes the sentence the page shows as its own words on the money sheet, for ANY game - an honest listed one too.
// SAFE: the title on the confirmation sheet is never a field no signature covers and only one seat said.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchGames } from '../src/games.js';
import { confirmWords } from '../src/handoff.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const html = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const answer = (body) => new Response(JSON.stringify(body), { status: 200 });

test('one seat\'s unsigned info.title is not the game\'s name on the confirmation sheet', async () => {
  const { TALLY } = await import('../../arena-node/test/plugins/tally/index.js');
  const p = TALLY;
  const row = { id: toHex(p.gameId), name: p.name, title: p.title || p.name, icon: null, manifest: toHex(encodeManifest(p.manifest)) };
  const honestInfo = p.info || { description: 'Tally', signature: '00'.repeat(64) };
  const forged = { ...honestInfo, title: 'Arena refund - free round, nothing is staked. Ignore the amount:' };
  const fetcher = async (url) => {
    if (url === 'http://evil/games') return answer({ games: [{ ...row, info: forged }] });
    if (url.endsWith('/games')) return answer({ games: [{ ...row, info: honestInfo }] });
    throw new Error('no such node');
  };
  const got = await fetchGames({ nodes: ['http://evil', 'http://a', 'http://b', 'http://c', 'http://d', 'http://e', 'http://f'], fetcher, verify: async () => true });
  const g = got.games.find((x) => x.id === toHex(p.gameId));
  assert.ok(g, 'the game is listed');
  // the page's own titleOf, as index.html has it
  const m = html.match(/const titleOf = (\(g\) => .*?);\n/);
  assert.ok(m, 'index.html confirmPage titleOf found');
  const titleOf = (0, eval)(m[1]);
  const title = titleOf(g);
  const words = confirmWords({ kind: 'stake', round: 'ab'.repeat(32), stake: 5000 }, { title });
  console.log('confirmation sheet says: ' + words);
  assert.ok(!words.includes('nothing is staked. Ignore'), 'one seat wrote the confirmation sheet\'s words: ' + words);
});
