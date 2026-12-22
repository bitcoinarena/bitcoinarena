// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5967 (live after the 42h roll, 2026-12-20: the seats unresponsive 1-4 min in every 10, bunched loop holds ~190/h on one seat from
// 10-22/h): #5961 read every indexed marker table one round id per query. head_to_head_decisions holds one row for each of ~925k rounds,
// so a used-round read was ~1.1M queries (7.2 s against 2.1 s on a seat store copy, minutes on a loaded seat) every 10 min of a sweep.
// Safe behaviour: a table of one row per id is read `page` ids a query, a table of many rows per id never more than `page` rows a query,
// and the ids are the same as the one read's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';

const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); return b; };

test('#5967: the used ids of a table of one row per round take ids/page queries, a table of many rows per round at most page rows a query', async () => {
  const { readUsedRounds, readUsedRoundsSliced, USED_PAGE } = await import('../src/transcript-prune.js');
  const db = openStore(':memory:');
  // head_to_head_decisions' shape: one row per round, its key leads with round_id
  db.exec('CREATE TABLE IF NOT EXISTS sparse_marks (round_id BLOB NOT NULL PRIMARY KEY, n INTEGER)');
  // market_reported's shape: few rounds, many rows each
  db.exec('CREATE TABLE IF NOT EXISTS dense_marks (round_id BLOB NOT NULL, k INTEGER NOT NULL, PRIMARY KEY (round_id, k))');
  const SPARSE = 20000, DENSE = 12, PER = 5000;
  const sp = db.prepare('INSERT INTO sparse_marks (round_id, n) VALUES (?, ?)'), de = db.prepare('INSERT INTO dense_marks (round_id, k) VALUES (?, ?)');
  db.exec('BEGIN');
  for (let r = 1; r <= SPARSE; r++) sp.run(id(r), r);
  for (let r = 1; r <= DENSE; r++) for (let k = 0; k < PER; k++) de.run(id(500000 + r), k);
  db.exec('COMMIT');
  const once = readUsedRounds(db);

  const calls = { sparse_marks: [], dense_marks: [] };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    const t = /\bFROM (sparse_marks|dense_marks)\b/.exec(sql);
    if (!t) return st;
    return { all: (...a) => { const out = st.all(...a); calls[t[1]].push(out.length); return out; }, get: st.get.bind(st), iterate: st.iterate.bind(st) };
  };
  const sliced = await readUsedRoundsSliced(db, { yieldNow: async () => {} });
  db.prepare = prepare;

  assert.equal(sliced.ids.size, once.ids.size, 'the same number of used ids');
  for (const k of once.ids) assert.ok(sliced.ids.has(k), 'every id of the one read is in the sliced read');
  const most = SPARSE / USED_PAGE + 3;
  console.log(`  sparse: ${calls.sparse_marks.length} queries for ${SPARSE} ids (at most ${most}); dense: ${calls.dense_marks.length} queries, most rows a query ${Math.max(...calls.dense_marks)}`);
  assert.ok(calls.sparse_marks.length <= most, `a table of one row per round is read ${USED_PAGE} ids a query (${calls.sparse_marks.length} queries for ${SPARSE} ids)`);
  assert.ok(Math.max(...calls.dense_marks) <= USED_PAGE, 'no query answers more than a page of rows');
  assert.ok(calls.dense_marks.length >= DENSE, 'a dense table is read past each round by a seek, not in one walk');
});
