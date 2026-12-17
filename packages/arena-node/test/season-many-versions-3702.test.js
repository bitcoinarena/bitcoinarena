// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3702 (feedback #466): a seat reads GET /season-rounds?game=<comma list> of at most 16 ids. Up/Down hosts 27 versions, so the
// network board asked every seat for 27 ids at once, every seat answered 404 "this node hosts no game by that name", and each seat's board
// was its own rounds alone - "from 1 of the N nodes asked", every round left out (live 2026-12-01: btc-updown-15m answered 0 of 17 on all
// seven the seat host's seats, Next Block with 9 versions 13-14 of 17). A game with more versions is now asked in groups of at most 16.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { hostedPlugins } from '../src/plugins.js';
import { opts, b32 } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('a game hosted in 27 versions: every seat is asked in lists of at most 16 ids and counts as answered', async () => {
  // the reference game and 26 more versions of it under its name (a Map is taken as already hosted)
  const hosted = new Map(hostedPlugins(HOSTED));
  const [, one] = [...hosted][0];
  for (let k = 1; k <= 26; k++) { const gameId = new Uint8Array(32).fill(k); hosted.set(toHex(gameId), Object.freeze({ ...one, gameId })); }
  const all = [...hosted.values()].filter((p) => p.name === one.name).map((p) => toHex(p.gameId)).sort();
  assert.equal(all.length, 27);
  const peers = ['http://127.0.0.1:9/seat-a'];
  const peerNode = toHex(schnorr.getPublicKey(b32(0xa1)));
  const asked = [];
  const seasonFetch = async (u) => {
    if (/\/identity\?/.test(u)) return new Response('no', { status: 404 });
    const q = new URL(u).searchParams.get('game').split(',');
    asked.push(q);
    // what a real seat answers (seasonQuery): a list of more than 16 ids is read as a name
    if (q.length > 16) return new Response(JSON.stringify({ ok: false, why: 'this node hosts no game by that name' }), { status: 404 });
    return new Response(JSON.stringify({ node: peerNode, rounds: [] }), { status: 200 });
  };
  const d = await serve(openStore(':memory:'), { plugins: hosted, port: 0, peers, seasonFetch, ...opts });
  try {
    const s = await (await fetch(`http://127.0.0.1:${d.port}/season?game=${one.name}&days=30&scope=network`)).json();
    assert.equal(s.scope, 'network');
    assert.deepEqual(s.seats, { asked: 1, answered: 1 }, 'the peer answered the board');
    assert.ok(asked.length >= 2 && asked.every((q) => q.length <= 16), `asks of ${asked.map((q) => q.length).join(', ')} ids`);
    assert.deepEqual([...new Set(asked.flat())].sort(), all, 'every version asked');
  } finally { await d.close(); }
});
