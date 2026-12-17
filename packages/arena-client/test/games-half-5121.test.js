// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (the owner 2026-12-15 15:08Z: the lobby at "Finding the nodes …" while seven seats answered in 3-8 s): once half the seats have
// answered GET /games, the rest get 1 s more - the slow half no longer holds the games screen for the read's whole limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGames } from '../src/games.js';

test('#5121 half the seats in, the slow half is not waited for past 1 s', async () => {
  const nodes = Array.from({ length: 8 }, (_, i) => `http://s${i}`);
  const slow = new Set(nodes.slice(4));
  const fetcher = (url, o) => new Promise((res, no) => {
    const go = () => res({ ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ games: [] }), json: async () => ({ games: [] }), body: null, arrayBuffer: async () => new TextEncoder().encode('{"games":[]}').buffer });
    const t = setTimeout(go, slow.has(url.replace(/\/games$/, '')) ? 6000 : 20);
    if (o && o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); });
  });
  const t0 = Date.now();
  const got = await fetchGames({ nodes, fetcher, answerMs: 8000, verify: () => true });
  const ms = Date.now() - t0;
  assert.ok(ms < 2500, `took ${ms} ms`);
  assert.equal(got.refused.filter((x) => /did not answer/.test(x)).length, 4);
});
