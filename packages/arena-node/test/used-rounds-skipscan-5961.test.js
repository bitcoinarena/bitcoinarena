// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5961 (live 2026-12-20 01:34-01:49Z: each seat's main thread frozen 33-73 s inside pread64 on its store, about every 10 minutes
// while a prune sweep ran): readUsedRoundsSliced read a marker table in pages of DISTINCT round ids, and market_reported holds 7-11M rows
// for only ~322 rounds - its first page of 2,000 ids walked the whole covering index in one synchronous call. The ids are now read one a
// step by a seek in the index that leads with round_id: the same ids, and no single call walks the table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { openStore } from '../src/store.js';

const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); return b; };

test('the used ids of a table with few rounds and many rows each: the same ids, read one seek a step, no call walks the table', async (t) => {
  const { readUsedRounds, readUsedRoundsSliced } = await import('../src/transcript-prune.js');
  const db = openStore(':memory:');
  // the table as order-batch.js makes it: its primary key leads with round_id
  db.exec('CREATE TABLE IF NOT EXISTS market_reported (round_id BLOB NOT NULL, k INTEGER NOT NULL, order_id TEXT NOT NULL, PRIMARY KEY (round_id, k, order_id))');
  // a marker table that may hold a NULL and a text id beside the blob ones: the skip-scan keeps them as the one read does
  db.exec('CREATE TABLE IF NOT EXISTS skip_marks (round_id, n INTEGER)');
  db.exec('CREATE INDEX IF NOT EXISTS skip_marks_round ON skip_marks (round_id, n)');
  const ROUNDS = 300, PER = 2000;
  const put = db.prepare('INSERT INTO market_reported (round_id, k, order_id) VALUES (?, ?, ?)');
  db.exec('BEGIN');
  for (let r = 1; r <= ROUNDS; r++) { const rid = id(r); for (let k = 0; k < PER; k++) put.run(rid, k, 'o'); }
  const mark = db.prepare('INSERT INTO skip_marks (round_id, n) VALUES (?, ?)');
  for (let n = 0; n < 50; n++) { mark.run(null, n); mark.run('text-id', n); mark.run(id(100000 + (n % 5)), n); mark.run(7, n); }
  db.exec('COMMIT');

  // the old path's whole read of the table, timed: what one call cost before
  let t0 = performance.now();
  const oneShot = db.prepare('SELECT DISTINCT round_id FROM market_reported ORDER BY round_id LIMIT 2000').all();
  const wholeMs = performance.now() - t0;
  assert.equal(oneShot.length, ROUNDS);

  t0 = performance.now();
  const once = readUsedRounds(db);
  const onceMs = performance.now() - t0;

  // every statement on market_reported and every call of it, timed and counted
  const calls = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/\bFROM market_reported\b/.test(sql)) return st;
    const timed = (fn) => (...a) => { const s = performance.now(); const out = fn(...a); calls.push({ sql, ms: performance.now() - s, rows: Array.isArray(out) ? out.length : out ? 1 : 0 }); return out; };
    return { all: timed(st.all.bind(st)), get: timed(st.get.bind(st)), iterate: (...a) => { calls.push({ sql, ms: 0, rows: -1 }); return st.iterate(...a); } };
  };
  let yields = 0;
  t0 = performance.now();
  const sliced = await readUsedRoundsSliced(db, { yieldNow: async () => { yields += 1; } });
  const slicedMs = performance.now() - t0;
  db.prepare = prepare;

  assert.equal(sliced.tables, once.tables, 'the same marker tables');
  assert.equal(sliced.ids.size, once.ids.size, 'the same number of used ids');
  for (const k of once.ids) assert.ok(sliced.ids.has(k), 'every id of the one read is in the sliced read');
  for (const k of sliced.ids) assert.ok(once.ids.has(k), 'and no id the one read has not');

  // kanban #5967: a call answers at most a page of index rows (not one id), and the next one seeks past the last id read
  assert.ok(calls.length >= ROUNDS, `market_reported is read past each round by a seek (${calls.length} calls for ${ROUNDS} rounds)`);
  for (const c of calls) {
    assert.ok(/ORDER BY round_id LIMIT \?$/.test(c.sql) || /round_id IS NULL .* LIMIT 1$/.test(c.sql), `every read of the table is capped: ${c.sql}`);
    assert.ok(c.rows >= 0 && c.rows <= 2000, `no call answers more than a page of rows (${c.rows})`);
  }
  const longest = Math.max(...calls.map((c) => c.ms));
  t.diagnostic(`rows ${ROUNDS * PER}, rounds ${ROUNDS}: old page call ${wholeMs.toFixed(2)} ms, longest new call ${longest.toFixed(3)} ms, ` +
    `new sliced read ${slicedMs.toFixed(2)} ms in ${calls.length} calls, one-hold read ${onceMs.toFixed(2)} ms, yields ${yields}`);
  assert.ok(longest < wholeMs / 5, `no single call walks the table (longest ${longest.toFixed(3)} ms, the whole walk ${wholeMs.toFixed(2)} ms)`);
});
