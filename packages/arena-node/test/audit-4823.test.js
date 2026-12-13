// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4823 - wf20 f0-game-gossip-1 (audit, game-author angle): a seat fetches a game it does not host only to judge a proof (judgeGameOf, kanban #1326)
// from whatever seat lists it, installs it under <plugins>-judge and keeps it in judgeGames for good - no bound, no eviction. The game id
// comes from the proof's own contract, and a slash-start ask (slash-start-run.js check: public presig, any fee input) reaches the judge
// for a 'client' or 'table' proof of any contract. A game author who signs N games of their own and lists them on one seat makes every
// holder install, load and keep all N.
// SAFE: the games kept only to judge are bounded (here: at most 8 of 24 distinct games asked about).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { testGame } from './plugins/sign.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';

const N = 24, BOUND = 8;

test('wf20-f0-game-gossip-1: games fetched only to judge are kept without bound', { timeout: 300000 }, async () => {
  const games = Array.from({ length: N }, (_, i) => testGame({ name: `author-game-${i}`, dev: 'hostile-author', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS }));
  const a = await serve(openStore(), { plugins: games, port: 0 });
  const A = `http://127.0.0.1:${a.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf20-judge-'));
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, peers: [A] });
  try {
    let fetched = 0;
    for (const g of games) { const got = await b.judge.gameOf({ gameId: g.gameId }); if (got) fetched++; }
    let onDisk = 0; try { onDisk = readdirSync(`${dir}-judge`).filter((x) => /^[0-9a-f]{64}$/.test(x)).length; } catch { onDisk = 0; }
    const held = b.judge.held().length;
    console.log('  MEASURED wf20-f0-game-gossip-1:', JSON.stringify({ asked: N, fetched, judgeHeld: held, onDisk }));
    assert.ok(held <= BOUND, `the seat keeps ${held} games fetched only to judge (of ${N} a hostile author listed): no bound`);
    assert.ok(onDisk <= BOUND, `the seat keeps ${onDisk} judged packages on disk: no bound`);
    // kanban #4823: every game was still judged, and one evicted is fetched again when a proof names it later
    assert.equal(fetched, N, 'each game asked about was fetched to judge');
    assert.ok(await b.judge.gameOf({ gameId: games[0].gameId }), 'an evicted game is fetched again when asked');
  } finally { await new Promise((r) => b.http.close(r)); await new Promise((r) => a.http.close(r)); }
});
