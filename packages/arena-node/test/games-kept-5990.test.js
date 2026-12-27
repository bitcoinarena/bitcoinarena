// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990: the list of games is kept by the browser for a minute: a game's own client that opens finds the one the lobby has just read. A family's pages stay as they were.
import test from 'node:test';
import assert from 'node:assert/strict';
import { joinedWithLock } from './lock-fixture.js';
test('GET /games names a minute, and is the same answer for every asker', async () => {
  const s = await joinedWithLock(); try {
    const a = await fetch(`http://127.0.0.1:${s.d.port}/games`), j = await a.json(); assert.equal(a.status, 200); assert.ok(Array.isArray(j.games));
    const age = Number(/max-age=(\d+)/.exec(a.headers.get('cache-control'))[1]); assert.ok(age >= 60 && age <= 120, String(age)); assert.match(a.headers.get('cache-control'), /stale-while-revalidate=\d+/);
    assert.ok(!/origin|cookie|authorization/i.test(a.headers.get('vary') || ''), 'one copy for the lobby and the game'); assert.equal(a.headers.get('access-control-allow-origin'), '*');
  } finally { await s.d.close(); }
});
