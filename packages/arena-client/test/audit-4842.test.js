// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4842 (audit wf20-f0-pat-h2h-1, the way around the #4277 fix): revealsOfRound counted listed addresses per path, so a join link naming the
// live committee (five seats behind one public host) plus two boxes that are no seat, three paths each, won 2 host votes to 1 AND 6 addresses to 5:
// the page (index.html ARENA_GAME.reveals, kept in revealsSeen) showed a made-up opponent move. With the round's committee the addresses beyond
// its n seats are added to the two a move needs (addressesForShare, #3593).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revealsOfRound } from '../src/head-to-head.js';

const ROUND = 'ab'.repeat(32), ME = 'e1'.repeat(32), OPP = 'e2'.repeat(32);
const committee = [1, 2, 3, 4, 5].map((i) => String(i).repeat(64));
const honest = [1, 2, 3, 4, 5].map((i) => `https://h.example/guardian-${i}`);
const junk = ['https://evil-a.example/x', 'https://evil-a.example/y', 'https://evil-a.example/z',
  'https://evil-b.example/x', 'https://evil-b.example/y', 'https://evil-b.example/z'];

const reply = (body) => { const bytes = new TextEncoder().encode(body); let done = false;
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => body, arrayBuffer: async () => bytes.buffer,
    body: { getReader: () => ({ read: async () => (done ? { done: true } : (done = true, { done: false, value: bytes })), cancel: async () => {}, releaseLock: () => {} }), cancel: async () => {} } }; };
const fetcher = async (u) => reply(JSON.stringify({ reveals: [{ entry: ME, move: 0 }, { entry: OPP, move: u.startsWith('https://evil') ? 2 : 1 }] }));

test('audit-4842: junk paths of two non-seat boxes do not outvote five seats on the opponent move', async () => {
  const got = await revealsOfRound({ roundIdHex: ROUND, nodes: [...honest, ...junk], fetcher, committee });
  console.log(`FACTS: moves read ${JSON.stringify(got)} (five seats serve opponent move 1; six junk paths of two boxes serve 2)`);
  assert.notEqual(got[OPP], 2, 'six junk paths of two boxes set the opponent move the page shows against five seats');
});

test('audit-4842: the committee alone, behind one host, still gives both moves', async () => {
  const got = await revealsOfRound({ roundIdHex: ROUND, nodes: honest, fetcher, committee });
  assert.deepEqual(got, { [ME]: 0, [OPP]: 1 });
});
