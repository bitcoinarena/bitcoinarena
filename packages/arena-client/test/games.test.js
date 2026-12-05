// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAMES FIRST, THEN THE GAME'S CLIENT: the games the named nodes host, each kept only when the manifest a
// node served hashes to the id it named; and a game's client file run only when its SHA-256 is one of that manifest's
// clients[].
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fetchGames, gameClientFile, rowsOfGame } from '../src/games.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { MARKET, MARKET_CLIENT_PATH } from '../../arena-node/test/plugins/market/index.js';
import { TALLY } from '../../arena-node/test/plugins/tally/index.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const listed = (p) => ({ id: toHex(p.gameId), name: p.name, title: p.title || p.name, icon: null, manifest: toHex(encodeManifest(p.manifest)) });
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const sha256 = async (b) => createHash('sha256').update(b).digest();

test('the games of the named nodes: both hosted games, pinned first, a manifest that is another game refused', async () => {
  const market = MARKET.registration;
  const fetcher = async (url) => {
    if (url === 'http://a/games') return answer({ games: [listed(market), listed(NEXTBLOCK)] });
    if (url === 'http://b/games') return answer({ games: [listed(NEXTBLOCK), { ...listed(TALLY), id: toHex(NEXTBLOCK.gameId) }] });
    if (url === 'http://c/games') return answer({}, 503);
    throw new Error('no such node');
  };
  const got = await fetchGames({ nodes: ['http://a', 'http://b/', 'http://c', 'http://d'], fetcher });
  assert.deepEqual(got.games.map((g) => [g.name, g.known, g.attested, g.nodes]), [
    ['nextblock', true, false, ['http://a', 'http://b']],
    ['btc-close', true, true, ['http://a']],
  ]);
  assert.equal(got.refused.length, 3, got.refused.join('\n'));
  assert.ok(got.refused.some((r) => /http:\/\/b: game .*its manifest is another game/.test(r)));
  assert.ok(got.refused.some((r) => /http:\/\/c: answered 503/.test(r)));
  assert.ok(got.refused.some((r) => /http:\/\/d: no such node/.test(r)));
  await assert.rejects(fetchGames({ nodes: [], fetcher }), /named none/);
});

test('a game client runs only from bytes whose SHA-256 its manifest names', async () => {
  const bytes = readFileSync(MARKET_CLIENT_PATH);
  const game = { name: 'btc-close', manifest: MARKET.registration.manifest };
  const served = (b) => async () => new Response(b);
  const good = await gameClientFile({ game, url: 'games/btc-close/index.html', digest: sha256, fetcher: served(bytes) });
  assert.equal(good.ok, true);
  assert.equal(good.hash, toHex(createHash('sha256').update(bytes).digest()));
  assert.deepEqual(Buffer.from(good.bytes), bytes);
  // ONE BYTE CHANGED: not run
  const changed = Buffer.from(bytes); changed[changed.length - 2] ^= 1;
  const bad = await gameClientFile({ game, url: 'games/btc-close/index.html', digest: sha256, fetcher: served(changed) });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /which btc-close's manifest does not name: not run/);
  // A MANIFEST NAMING NO CLIENT, A MISSING FILE, NO DIGEST
  assert.match((await gameClientFile({ game: { name: 'tally', manifest: TALLY.manifest }, url: 'x', digest: sha256, fetcher: served(bytes) })).why, /names no client/);
  assert.match((await gameClientFile({ game, url: 'x', digest: sha256, fetcher: async () => new Response('', { status: 404 }) })).why, /answered 404/);
  await assert.rejects(gameClientFile({ game, url: 'x', fetcher: served(bytes) }), /no digest/);
});

test('the lobby rows of one game', () => {
  const rows = [{ id: '1', game: 'AA' }, { id: '2', game: 'bb' }, { id: '3' }];
  assert.deepEqual(rowsOfGame(rows, 'aa').map((r) => r.id), ['1']);
  assert.deepEqual(rowsOfGame(null, 'aa'), []);
});

// THE CHOOSER'S TILES: who plays each game - the highest count any seat gives, never their sum, since the seats
// of a committee hold the same entries - and its description only when its developer signed it.
test('a tile\'s players are the most any seat counts, and its description shows only signed by its developer', async () => {
  const { ROCK_PAPER_SCISSORS } = await import('../../rock-paper-scissors/plugin/rock-paper-scissors.js');
  const { checkedGameInfo } = await import('../src/games.js');
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const rps = { ...listed(ROCK_PAPER_SCISSORS), info: ROCK_PAPER_SCISSORS.info };
  const fetcher = async (url) => {
    if (url === 'http://a/games') return answer({ games: [{ ...rps, live: { rounds: 3, players: 12 } }] });
    if (url === 'http://b/games') return answer({ games: [{ ...rps, live: { rounds: 4, players: 9 } }] });
    if (url === 'http://c/games') return answer({ games: [{ ...rps }] });
    throw new Error('no such node');
  };
  const got = await fetchGames({ nodes: ['http://a', 'http://b', 'http://c'], fetcher });
  const g = got.games[0];
  assert.deepEqual([g.nodes.length, g.live], [3, { rounds: 3, players: 9 }]);   // kanban #4148: the lower median of the seats' counts, not the most one says
  const verify = (sig, msg, pub) => { try { return ed25519.verify(sig, msg, pub); } catch { return false; } };
  const info = await checkedGameInfo(g, async (...a) => verify(...a));
  assert.equal(info.description, ROCK_PAPER_SCISSORS.info.description);
  const forged = await checkedGameInfo({ ...g, info: { ...g.info, description: 'free money' } }, async (...a) => verify(...a));
  assert.equal(forged, null, 'a description its developer did not sign is not shown');
  assert.equal(await checkedGameInfo({ ...g, info: null }, verify), null);
});

test('a seat reached at two addresses hosts a game once (2026-10-14 07:42Z: "28 nodes" for 14, a phone off the tailnet)', async () => {
  const k = (n) => n.repeat(64);
  const seats = { 'https://tn4.bitcoin-arena.io/guardian-1': k('a'), 'https://seat.example.com/guardian-1': k('a'),
    'https://tn4.bitcoin-arena.io/fed2-1': k('b'), 'https://seat.example.com/fed2-1': k('b'), 'http://old': null };
  const fetcher = async (url) => {
    const at = url.replace(/\/games$/, '');
    return answer({ ...(seats[at] ? { node: seats[at] } : {}), games: [listed(NEXTBLOCK)] });
  };
  const got = await fetchGames({ nodes: Object.keys(seats), fetcher });
  // kanban #3253: the count is of keys, but every address stays in game.nodes - the key is the seat's own unsigned word, and one seat
  // naming another's key must not push the other's address out (the shop hands a paid record to game.nodes)
  assert.equal(got.games[0].nodeCount, 3, 'two seats with keys, once each; a seat that names no key counts by its address');
  assert.deepEqual(got.games[0].nodes, Object.keys(seats), 'every address that answered is asked');
});

test('a tile showing version 2 runs version 3\'s newer client file - the same developer\'s - and never another developer\'s', async () => {
  const { MANIFEST_V2 } = await import('../../btc-updown/plugin/btc-updown-v2.js');
  const { MANIFEST_V3 } = await import('../../btc-updown/plugin/btc-updown-v3.js');
  const { UPDOWN_CLIENT_V3_FILE } = await import('../../arena-node/test/plugins/updown/index.js');
  const v3file = readFileSync(UPDOWN_CLIENT_V3_FILE);
  const served = async () => new Response(v3file);
  const v2 = { name: 'btc-updown-15m', manifest: MANIFEST_V2 };
  const v3 = { name: 'btc-updown-15m', manifest: MANIFEST_V3 };
  assert.equal((await gameClientFile({ game: v2, url: 'u', digest: sha256, fetcher: served })).ok, false, 'version 2 alone does not name it');
  assert.equal((await gameClientFile({ game: { ...v2, older: [v3] }, url: 'u', digest: sha256, fetcher: served })).ok, true, 'the tile holds version 3');
  assert.equal((await gameClientFile({ game: v3, url: 'u', digest: sha256, fetcher: served })).ok, true);
  const other = { name: 'btc-updown-15m', manifest: { ...MANIFEST_V3, gameDevPubkey: new Uint8Array(32).fill(9) } };
  assert.equal((await gameClientFile({ game: { ...v2, older: [other] }, url: 'u', digest: sha256, fetcher: served })).ok, false, 'another developer\'s manifest does not count');
});
