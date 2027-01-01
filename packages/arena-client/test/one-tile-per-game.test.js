// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//: each game showed twice on the v2 page - its 2026.0.1 manifest and its 2026.0.2 update
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneTilePerGame, inLobby, enteredRound, linkedGame, OUT_OF_LOBBY } from '../src/games.js';

const g = (id, name, version, rounds, devKey = 'dev') => ({ id, name, devKey, manifest: { version }, live: { rounds, players: 0 }, nodes: [] });

test('one tile per game: the newest version with live rounds, else the newest (kanban #685, #5121b); the others listed', () => {
  const tiles = oneTilePerGame([g('rps1', 'rock-paper-scissors', 1, 3), g('rps2', 'rock-paper-scissors', 2, 0),
    g('nb1', 'nextblock', 1, 2), g('nb2', 'nextblock', 2, 1), g('ud1', 'btc-updown-15m', 1, 0), g('ud2', 'btc-updown-15m', 2, 0)]);
  const by = Object.fromEntries(tiles.map((t) => [t.name, t]));
  console.log('  TILES:', JSON.stringify(tiles.map((t) => [t.name, t.id, t.versions])));
  assert.equal(tiles.length, 3);
  assert.equal(by['rock-paper-scissors'].id, 'rps1', 'kanban #5121b: only version 1 has live rounds - it plays until version 2 has a round');
  assert.equal(by['rock-paper-scissors'].live.rounds, 3);
  assert.equal(by.nextblock.id, 'nb2', 'both live: the newest');
  assert.equal(by['btc-updown-15m'].id, 'ud2', 'none live: the newest');
  assert.deepEqual(by.nextblock.versions, ['nb2', 'nb1']);
});

test('another developer\'s game of the same name is its own tile', () => {
  assert.equal(oneTilePerGame([g('a', 'nextblock', 1, 0, 'dev1'), g('b', 'nextblock', 2, 0, 'dev2')]).length, 2);
});

test('a tile without a description of its own shows the one its developer signed for an older version, checked against that id', async () => {
  const { checkedGameInfoOfTile } = await import('../src/games.js');
  const { generateKeyPairSync, sign, verify } = await import('node:crypto');
  const { gameInfoDigest } = await import('../../arena-protocol/src/game-info.js');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  const id1 = 'aa'.repeat(32); const id2 = 'bb'.repeat(32);
  const text = { description: 'the game', website: '' };
  const sig1 = sign(null, Buffer.from(gameInfoDigest(Buffer.from(id1, 'hex'), text)), privateKey).toString('hex');
  const ver = async (s, m) => verify(null, Buffer.from(m), publicKey, Buffer.from(s));
  const v1 = { id: id1, name: 'x', devKey: 'd', manifest: { version: 1, gameDevPubkey: pub }, live: { rounds: 0 }, info: { ...text, signature: sig1 } };
  const v2 = { id: id2, name: 'x', devKey: 'd', manifest: { version: 2, gameDevPubkey: pub }, live: { rounds: 0 }, info: { ...text, signature: sig1 } };
  const [tile] = oneTilePerGame([v1, v2]);
  assert.equal(tile.id, id2);
  const got = await checkedGameInfoOfTile(tile, ver);
  console.log('  INFO OF THE v2 TILE:', JSON.stringify(got), '- v2 alone:', JSON.stringify(await checkedGameInfoOfTile({ ...v2, older: [] }, ver)));
  assert.equal(got.description, 'the game');
  assert.equal(await checkedGameInfoOfTile({ ...v2, older: [] }, ver), null, 'v1\'s signature does not stand for v2\'s id');
});

// kanban #5121b (live 2026-12-15 18:36Z: the tiles "rock-paper-scissors" and "btc-updown-15m", a letter for an icon, Up/Down 0 rounds)
test('#5121b the tile plays the newest version with rounds; its title and icon come from a version the seats agree on', () => {
  const v = (id, version, rounds, o = {}) => ({ id, name: 'btc-updown-15m', devKey: 'dev', manifest: { version }, live: { rounds, players: 0 }, nodes: [], title: 'btc-updown-15m', icon: null, ...o });
  const old = v('ud29', 29, 2, { title: 'Bitcoin Up or Down', titleAgreed: true, icon: 'https://seat3/game-icon?game=ud29' });
  let [t] = oneTilePerGame([old, v('ud30', 30, 0)]);
  assert.deepEqual([t.id, t.title, t.icon, t.live.rounds], ['ud29', 'Bitcoin Up or Down', 'https://seat3/game-icon?game=ud29', 2], 'v30 has no round yet: v29 plays');
  // v30 has rounds, its title not agreed yet: it plays, with v29's words
  [t] = oneTilePerGame([old, v('ud30', 30, 1)]);
  assert.deepEqual([t.id, t.title, t.icon, t.live.rounds], ['ud30', 'Bitcoin Up or Down', 'https://seat3/game-icon?game=ud29', 1], 'Up/Down counts the version its lobby lists');
  assert.deepEqual(t.older.map((g) => g.id), ['ud29']);
  // agreed: its own words
  [t] = oneTilePerGame([old, v('ud30', 30, 1, { title: 'Bitcoin Up or Down v30', titleAgreed: true, icon: 'https://seat1/x' })]);
  assert.deepEqual([t.title, t.icon], ['Bitcoin Up or Down v30', 'https://seat1/x']);
});

// kanban #8439 (owner 2027-01-01): Rock Paper Scissors has no tile and no way in by a link until the owner brings it back; a round the player is in still opens
const OUT_GAMES = [g('rps1', 'rock-paper-scissors', 1, 3), g('rps2', 'rock-paper-scissors', 2, 0), g('rpsx', 'rock-paper-scissors', 1, 1, 'dev2'), g('nb1', 'nextblock', 1, 2), g('ud1', 'btc-updown-15m', 1, 0)];

test('#8439 inLobby drops every tile of Rock Paper Scissors, every version and developer, and nothing else', () => {
  const all = oneTilePerGame(OUT_GAMES);
  assert.equal(all.filter((t) => t.name === 'rock-paper-scissors').length, 2);
  assert.deepEqual(inLobby(all), all.filter((t) => t.name !== 'rock-paper-scissors'));
  assert.deepEqual(inLobby(all).map((t) => t.name), ['nextblock', 'btc-updown-15m']);
  assert.deepEqual(inLobby(null), []);
  assert.deepEqual([...OUT_OF_LOBBY], ['rock-paper-scissors']);
});

test('#8439 linkedGame: by name and by version id, a game out of the lobby only with an entry', () => {
  const all = oneTilePerGame(OUT_GAMES);
  for (const named of ['rock-paper-scissors', 'rps2', 'RPS1']) {
    assert.equal(linkedGame(named, OUT_GAMES, all, false), null, `${named} without an entry`);
    assert.equal(linkedGame(named, OUT_GAMES, all, true)?.name, 'rock-paper-scissors', `${named} with an entry`);
  }
  assert.equal(linkedGame('rps2', OUT_GAMES, all, true).id, 'rps2', 'the version named, not the tile shown');
  for (const entered of [false, true]) {
    assert.equal(linkedGame('nextblock', OUT_GAMES, all, entered).id, 'nb1');
    assert.equal(linkedGame('ud1', OUT_GAMES, all, entered).id, 'ud1');
    assert.equal(linkedGame('no-such-game', OUT_GAMES, all, entered), null);
    assert.equal(linkedGame(null, OUT_GAMES, all, entered), null);
  }
});

test('#8439 enteredRound: the round of returned=, of round=, or of this tab\'s own link, with a stake out', () => {
  const asked = [], out = (id) => { asked.push(id); return id === 'aa11'; };
  assert.equal(enteredRound('?returned=AA11', null, out), true, 'returned=');
  assert.equal(enteredRound('?game=rock-paper-scissors&round=aa11', null, out), true, 'round=');
  assert.equal(enteredRound('?game=rock-paper-scissors', 'aa11', out), true, 'consent');
  asked.length = 0;
  assert.equal(enteredRound('?game=rock-paper-scissors', null, out), false, 'none');
  assert.equal(enteredRound('?game=rock-paper-scissors', undefined, () => true), false, 'no round named: nothing is asked for');
  assert.deepEqual(asked, []);
  assert.equal(enteredRound('?round=bb22', null, out), false, 'a round without a stake of the player');
  assert.equal(enteredRound('?round=aa11', null, undefined), false, 'nothing to ask yet');
});
