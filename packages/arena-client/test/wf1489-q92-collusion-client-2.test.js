// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 collusion-client #2 (gap in #2709/#3829 under collusion): revealsOfRound counts one vote per HOST and needs two hosts. The live
// committee's seats sit behind one public host (https://h/guardian-1 .. /guardian-5), so its five honest seats are ONE vote; two colluding
// seats of the seven, each on its own host, are TWO votes and outvote them on the opponent's move - even while every honest seat serves the
// real move. The page (index.html ARENA_GAME.reveals) then keeps that 2-entry answer for the life of the tab (revealsSeen) and shows the
// flipped provisional verdict.
// Safe: five seats of seven serving the real move are not outvoted by two seats on their own hosts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revealsOfRound } from '../src/head-to-head.js';

const ROUND = 'ab'.repeat(32), ME = 'e1'.repeat(32), OPP = 'e2'.repeat(32);
const honest = ['https://h.example/guardian-1', 'https://h.example/guardian-2', 'https://h.example/guardian-3', 'https://h.example/guardian-4', 'https://h.example/guardian-5'];
const evil = ['https://evil-a.example', 'https://evil-b.example'];

test('wf1489-q92-collusion-client-2: two colluding seats on their own hosts do not outvote five honest seats on one host', async () => {
  const fetcher = async (u) => {
    const fake = u.startsWith('https://evil');
    const body = JSON.stringify({ reveals: [{ entry: ME, move: 0 }, { entry: OPP, move: fake ? 2 : 1 }] });
    return { ok: true, status: 200, text: async () => body, body: null,
      headers: { get: () => null }, arrayBuffer: async () => new TextEncoder().encode(body).buffer,
      // cappedText reads a stream; give one
      ...(() => { const bytes = new TextEncoder().encode(body); let done = false;
        return { body: { getReader: () => ({ read: async () => (done ? { done: true } : (done = true, { done: false, value: bytes })), cancel: async () => {}, releaseLock: () => {} }), cancel: async () => {} } }; })() };
  };
  const got = await revealsOfRound({ roundIdHex: ROUND, nodes: [...honest, ...evil], fetcher });
  console.log(`FACTS: moves read ${JSON.stringify(got)} (honest five serve opponent move 1, two colluders serve 2)`);
  assert.notEqual(got[OPP], 2, 'two seats of seven on their own hosts set the opponent\'s move the page shows, against five honest seats behind one host');
});
