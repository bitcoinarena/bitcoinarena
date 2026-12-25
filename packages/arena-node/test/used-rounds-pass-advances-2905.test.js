// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2905 (live 2026-12-02 after the roll of 11e5f4c59): the unused-round pass began a new sliced read of the used ids every time the
// sweep stood at its start (unusedAfter === 0), and returned - so it never pruned, the sweep never moved past 0, and the seat read ~890,000
// ids every 10 s: 86-90 % CPU against 38-43 % before, no "[lean] unused rounds" line. Once the read is in, the next pass must prune.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('after the sliced read is in, the next unused-round pass prunes and the sweep moves on', async () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('let unusedAfter = 0'), src.indexOf('const unusedClock = setInterval(unusedPass'));
  assert.ok(body.length > 0, 'the pass is found');
  let reads = 0; const prunes = [];
  const readUsedRoundsSliced = async () => { reads += 1; return { ids: new Set(), tables: '', builtMs: Date.now() }; };
  const pruneUnusedRounds = ({ afterRowid, used }) => { prunes.push(afterRowid); return { deleted: 0, rows: 1000, done: prunes.length >= 3, lastRowid: afterRowid + 1000, used }; };
  const make = new Function('readUsedRoundsSliced', 'pruneUnusedRounds', 'db', 'round', 'seating', 'toHex', 'PRUNE_EVERY_MS', 'UNUSED_PASS', 'UNUSED_PASS_MS', 'shuttingDown', 'process',
    `${body}; return { pass: unusedPass, after: () => unusedAfter };`);
  const env = { env: { ARENA_UNUSED_FIRST_MS: '0' } };
  const { pass, after } = make(readUsedRoundsSliced, pruneUnusedRounds, {}, { now: () => 0n, contractOf: () => null, forget: () => {} }, null, (x) => x, 3600000, 1000, 50, false, env);
  for (let k = 0; k < 6; k++) { pass(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); }
  assert.ok(prunes.length >= 3, `the pass prunes once the read is in (${prunes.length} prunes, ${reads} reads)`);
  assert.equal(reads, 1, 'one read for the sweep, not one per pass');
  assert.deepEqual(prunes.slice(0, 3), [0, 1000, 2000], 'the sweep moves on from rowid 0');
  assert.equal(after(), 0, 'and starts over once done');
});
