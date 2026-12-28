// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7107 (#6135): one node's malformed answer is left out, the others count.
// One seat's GET /games row with an object that has no usable text form ({"toString":1,"valueOf":1}, plain JSON) makes fetchGames throw after
// every other seat has answered: the loop over the seats' answers is outside any try.
// SAFE BEHAVIOUR: that seat's row is dropped, the games the honest seats serve are listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchGames } from '../src/games.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { encodeManifest } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const genuine = { id: toHex(NEXTBLOCK.gameId), name: NEXTBLOCK.name, manifest: toHex(encodeManifest(NEXTBLOCK.manifest)) };
const noText = { toString: 1, valueOf: 1 };
const honest = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`https://seat${i}.example`, { games: [genuine] }]));
const read = async (bad) => {
  const lists = { ...honest, 'https://bad.example': bad };
  const got = await fetchGames({ nodes: Object.keys(lists), fetcher: async (url) => {
    const n = String(url).replace(/\/games$/, '');
    if (n in lists) return answer(lists[n]);
    throw new Error('no such node');
  } });
  return got.games.map((g) => g.id);
};
const survives = async (bad) => {
  let ids = null, why = null;
  try { ids = await read(bad); } catch (e) { why = `${e.name}: ${e.message}`; }
  assert.equal(why, null, `one seat's answer ended the games read of six honest seats: ${why}`);
  assert.ok(ids.includes(genuine.id), 'the game six honest seats host is not listed');
};

test('control: a seat with a null row and a manifest that is no manifest costs only its own row', () => survives({ games: [null, { id: 'ab'.repeat(32), manifest: 'zz' }] }));
test('a row whose id has no text form does not end the read', () => survives({ games: [{ id: noText }] }));
test('an answer whose node has no text form does not end the read', () => survives({ node: noText, games: [genuine] }));
test('a row whose live counts have no number does not end the read', () => survives({ games: [{ ...genuine, live: { rounds: noText, players: noText } }] }));
