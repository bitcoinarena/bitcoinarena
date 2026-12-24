// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5961 (live 2026-12-20 01:34-01:49Z: each seat's main thread frozen 33-73 s inside pread64 on its store, about every 10 minutes
// while a prune sweep ran): readUsedRoundsSliced read a marker table in pages of DISTINCT round ids, and market_reported holds 7-11M rows
// for only ~322 rounds - its first page of 2,000 ids walked the whole covering index in one synchronous call. The ids are now read one a
// step by a seek in the index that leads with round_id: the same ids, and no single call walks the table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

  // THE WORK OF A CALL, COUNTED: the index rows SQLite steps over, seen by a function put first in the statement's WHERE (given the id's
  // length, not the id: a blob per row would be copied out to the function 1.2 million times)
  let visited = 0;
  db.function('visit', (_id) => { visited += 1; return 1; });
  const counted = (sql) => (/\bWHERE\b/.test(sql) ? sql.replace(/\bWHERE\b/g, 'WHERE visit(length(round_id)) AND') : sql.replace(/ ORDER BY /, ' WHERE visit(length(round_id)) ORDER BY '));

  // the old path's one call, which answers a page of DISTINCT ids: it steps over every row of the table
  const oneShot = db.prepare(counted('SELECT DISTINCT round_id FROM market_reported ORDER BY round_id LIMIT 2000')).all();
  assert.equal(oneShot.length, ROUNDS);
  assert.equal(visited, ROUNDS * PER, 'the count sees each row a call steps over');

  const once = readUsedRounds(db);

  // every statement on market_reported and every call of it: the rows it answered and the rows it stepped over
  const calls = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (!/\bFROM market_reported\b/.test(sql)) return prepare(sql);
    const st = prepare(counted(sql));
    const count = (fn) => (...a) => { visited = 0; const out = fn(...a); calls.push({ sql, visited, rows: Array.isArray(out) ? out.length : out ? 1 : 0 }); return out; };
    return { all: count(st.all.bind(st)), get: count(st.get.bind(st)), iterate: (...a) => { calls.push({ sql, visited: Infinity, rows: -1 }); return st.iterate(...a); } };
  };
  let yields = 0;
  const sliced = await readUsedRoundsSliced(db, { yieldNow: async () => { yields += 1; } });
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
  const most = Math.max(...calls.map((c) => c.visited)), all = calls.reduce((n, c) => n + c.visited, 0);
  t.diagnostic(`rows ${ROUNDS * PER}, rounds ${ROUNDS}: ${calls.length} calls, at most ${most} rows stepped over in one, ${all} in all, yields ${yields}`);
  assert.ok(calls.some((c) => c.visited > 0), 'the sliced read\'s calls were counted');
  assert.ok(most <= 2000, `no single call walks the table (the most one stepped over: ${most} of ${ROUNDS * PER} rows)`);
});
