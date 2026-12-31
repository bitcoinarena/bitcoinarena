// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259: a list that names an open round whose contract cannot be had says so (why.openMissing), so that the page does not take it for "no round is open".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLobby } from '../src/lobby.js';
import { keepRoundContract } from '../src/join.js';

const NOW = 1_800_000_000_000, GAME = 'ee'.repeat(32);
const seats = (rounds) => async (url) => {
  if (String(url).includes('/rounds')) return new Response(JSON.stringify({ node: 'cd'.repeat(32), nowMs: String(NOW), rounds }));
  if (String(url).includes('/round?')) return new Response('not now', { status: 503 });
  throw new Error('no such door');
};
const read = (rounds, more = {}) => fetchLobby({ nodes: ['http://a', 'http://b'], fetcher: seats(rounds), verify: () => true, nowMs: NOW, ...more });

test('#6259 an open round named without its contract is counted; a closed one, another game\'s and an empty list are not', async () => {
  assert.equal((await read([{ id: '1a'.repeat(32), entryCloseMs: String(NOW + 60000), game: { id: GAME } }])).why.openMissing, 1);
  assert.equal((await read([{ id: '2b'.repeat(32), entryCloseMs: String(NOW - 60000), game: { id: GAME } }])).why.openMissing, 0);
  assert.equal((await read([{ id: '3c'.repeat(32), entryCloseMs: String(NOW + 60000), game: { id: 'ff'.repeat(32) } }], { preferGames: [GAME] })).why.openMissing, 0);
  const none = await read([]);
  assert.deepEqual([none.why.openMissing, none.failed.length, none.asked], [0, 0, 2]);
});

test('#6259 #6991 a listed open round whose contract is here and not yet signed for by its nodes is not counted as missing', async () => {
  const id = '4d'.repeat(32);
  keepRoundContract(id, { nodes: [], gameId: new Uint8Array(32).fill(0xee), entryCloseMs: BigInt(NOW + 60000), startTimeMs: BigInt(NOW + 90000) }, 'http://a');
  assert.equal((await read([{ id, entryCloseMs: String(NOW + 60000), game: { id: GAME } }])).why.openMissing, 0);
});
