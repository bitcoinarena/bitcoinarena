// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3702 (measured 2026-12-02): every seat's full GET /season-rounds for Up/Down (days=90, every page) merges to one board - 23 rounds
// over 30 days, 67 over 90 - yet the seats' own network boards counted 14-23 and 47-67 while "answered by 14-16 of 17". A seat whose later
// page did not come (it timed out, or the connection dropped, while the answering seat's loop was held 5-7 s by its season read) counted as
// answered with the pages read so far: its rounds past the cut were missing from that board only, so every seat's board was another one.
// A page that fails for time or transport is now asked once more. Here three seats hand in the same two pages, the second fails once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { opts, b32 } from './window-fixture.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#3702 a later page that did not come is asked again: the board counts every page of every seat', async () => {
  const game = toHex(NEXTBLOCK_GAME_ID);
  const now = Date.now();
  const roundOf = (idByte, n) => ({ roundId: idByte.repeat(32), gameId: game, startMs: String(now - n * 3600000), void: false,
    entries: [{ player: toHex(b32(0x40 + n)), name: null, stakeMsat: '0', payoutMsat: '0', outcome: 'DELIVERED', score: 10 + n, roundKey: toHex(b32(0x40 + n)) }] });
  const A = roundOf('aa', 1), B = roundOf('bb', 2);
  const peers = ['http://127.0.0.1:9/seat-a', 'http://127.0.0.1:9/seat-b', 'http://127.0.0.1:9/seat-c'];
  const nodes = new Map(peers.map((p, i) => [p, toHex(schnorr.getPublicKey(b32(0xa1 + i)))]));
  const failed = new Set(); let asks = 0;
  const seasonFetch = async (u) => {
    if (/\/identity\?/.test(u)) return new Response('no', { status: 404 });
    const url = new URL(u); const seat = peers.find((p) => u.startsWith(p));
    if (url.pathname.endsWith('/season-rounds')) {
      asks++;
      const after = url.searchParams.get('after') || '';
      const node = nodes.get(seat);
      if (after === '') return new Response(JSON.stringify({ node, roundKeys: true, rounds: [A], next: A.roundId }), { status: 200 });
      // the second page: its first ask's connection drops, as a held seat's did
      if (!failed.has(seat)) { failed.add(seat); throw new TypeError('fetch failed'); }
      return new Response(JSON.stringify({ node, roundKeys: true, rounds: [B], next: null }), { status: 200 });
    }
    return new Response('not here', { status: 404 });
  };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts });
  try {
    const s = await (await fetch(`http://127.0.0.1:${d.port}/season?game=${game}&days=30&scope=network`)).json();
    console.log(`#3702 network board: ${s.rounds} rounds counted, ${s.leftOut} left out, answered ${s.seats.answered} of ${s.seats.asked}; ${asks} page asks`);
    assert.equal(s.seats.answered, 3);
    assert.equal(s.rounds, 2, 'the round on the second page counts too (three seats agree on it)');
    assert.equal(s.leftOut, 0);
  } finally { await d.close(); }
});
