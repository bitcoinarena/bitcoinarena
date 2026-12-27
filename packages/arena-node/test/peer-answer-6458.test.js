// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6458 (#6135): one node's malformed answer is left out, the others count.
// a22 n20-seat-nostr 1 (gap in #4227): ONE SEAT'S MALFORMED ROUND TAKES THE NETWORK SEASON DOWN. mergeSignedSeasonAccounts got a per-round
// try/catch in #4227; the merge by agreement (mergeSeasonAccountsSteps, GET /season?scope=network) did not. readRound calls String() on what the
// seat sent, and String({ toString: 0, valueOf: 0 }) throws. SAFE BEHAVIOUR: that round is left out, the round three honest seats agree on counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { b32, opts } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';

const key = (n) => toHex(schnorr.getPublicKey(b32(n)));
const base = (x) => `http://127.0.0.1:9/seat-${x}`;
const PLAYER = toHex(b32(0x5a));
const game = toHex(NEXTBLOCK_GAME_ID);
const POISON = { toString: 0, valueOf: 0 };   // plain JSON

const boardWith = async (bad) => {
  const peers = ['a', 'b', 'c', 'd'].map(base);
  const now = Date.now();
  const honest = { roundId: 'ee'.repeat(32), gameId: game, startMs: String(now - 3600000), void: false,
    entries: [{ player: PLAYER, name: 'bob', stakeMsat: '0', payoutMsat: '0', outcome: 'DELIVERED', score: 42 }] };
  const answers = new Map([['a', 0xa1], ['b', 0xa2], ['c', 0xa3]].map(([x, n]) => [base(x), { node: key(n), rounds: [honest] }]));
  answers.set(base('d'), { node: key(0xa4), rounds: bad ? [bad(honest)] : [honest] });
  const seasonFetch = async (u) => {
    if (u.includes('/identity?')) return new Response('no', { status: 404 });
    const at = peers.find((p) => u.startsWith(`${p}/`));
    return new Response(JSON.stringify(answers.get(at)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts });
  try {
    const r = await fetch(`http://127.0.0.1:${d.port}/season?game=nextblock&scope=network`);
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, text: text.slice(0, 200), rounds: j && j.rounds, players: j && Array.isArray(j.rows) ? j.rows.map((x) => x.player) : null };
  } finally { await d.close(); }
};

test('control: with four honest seats the network board shows the round', async () => {
  const b = await boardWith(null);
  assert.equal(b.status, 200, b.text);
  assert.deepEqual(b.players, [PLAYER]);
});

test('one seat\'s round with an object for its game id does not take the network board away', async () => {
  const b = await boardWith((h) => ({ ...h, roundId: 'dd'.repeat(32), gameId: POISON }));
  console.log('  MEASURED gameId:', JSON.stringify(b));
  assert.equal(b.status, 200, `one seat's malformed round: GET /season?scope=network answered ${b.status} ${b.text}`);
  assert.deepEqual(b.players, [PLAYER]);
});

test('one seat\'s entry with an object for its outcome does not take the network board away', async () => {
  const b = await boardWith((h) => ({ ...h, roundId: 'dd'.repeat(32), entries: [{ ...h.entries[0], outcome: POISON }] }));
  console.log('  MEASURED outcome:', JSON.stringify(b));
  assert.equal(b.status, 200, `one seat's malformed entry: GET /season?scope=network answered ${b.status} ${b.text}`);
  assert.deepEqual(b.players, [PLAYER]);
});
