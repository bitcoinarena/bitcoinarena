// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5867: round_census (kanban #5836) holds a row for every round and names it in a round_id column. The unused-rounds prune took every
// table with such a column as a mark of use: with the table filled, every round was used and none was pruned, and the sweep read the whole
// table in one query - a row object for each round a seat holds (966,568 measured on a copy of a seat's store); seats at their heap limit died
// in that call. Guarded here: round_census marks nothing and is not read by the sweep; an unused round with its census row is pruned (its
// census row may stay and is never read as live, kanban #5831) and a used one stays; and a marker table without an index on round_id is read row by row - no query of the sweep answers more rows than one page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StatementSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { fillRoundCensusAll, roundsOfRoot } from '../src/round-census.js';
import { pruneUnusedRounds, usedMarkerTables, readUsedRounds, readUsedRoundsSliced, idKey, COMMITTEE_TABLES, ROUND_INDEX_TABLES, USED_PAGE } from '../src/transcript-prune.js';

const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 28); return b; };
// a contract long enough for round_census to read its places (round-census.js reads bytes 2-3, 230-233 and 238-269)
const contract = (n) => { const b = Buffer.alloc(300, 7); b.writeUInt32BE(n, 238); return b; };
function storeWith(rounds) {
  const db = openStore(':memory:');
  const add = db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)');
  db.exec('BEGIN');
  for (let n = 1; n <= rounds; n++) add.run(id(n), contract(n));
  db.exec('COMMIT');
  assert.equal(fillRoundCensusAll(db), rounds, 'every round gets its census row');
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, rounds);
  return db;
}
// every StatementSync.all() made while `work` runs: [{ sql, rows }]
async function allsOf(work) {
  const real = StatementSync.prototype.all, seen = [];
  StatementSync.prototype.all = function all(...a) { const r = real.apply(this, a); seen.push({ sql: String(this.sourceSQL), rows: r.length }); return r; };
  try { return { answer: await work(), seen }; } finally { StatementSync.prototype.all = real; }
}

test('round_census is no marker table and no committee table: a round\'s census row is not a mark of use', () => {
  const db = openStore(':memory:');
  assert.ok(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'round_census'").get(), 'the store has the table');
  assert.ok(db.prepare('PRAGMA table_info(round_census)').all().some((c) => c.name === 'round_id'), 'and it names the round in a round_id column');
  assert.ok(!usedMarkerTables(db).includes('round_census'), 'it marks no round used');
  assert.ok(ROUND_INDEX_TABLES.includes('round_census'));
  assert.ok(!COMMITTEE_TABLES.includes('round_census'), 'pruned rows may stay and are filtered on read (round-census.js): the prune deletes none');
});

test('an unused round with its census row is pruned; a used one stays; a stale census row is never read as live', () => {
  const db = storeWith(3);
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(50), id(2), Buffer.from([2]));
  const p = pruneUnusedRounds({ db, nowMs: 2000, goesAt: () => 1000 });
  assert.equal(p.deleted, 2, 'the two rounds nobody used go');
  assert.deepEqual(db.prepare('SELECT round_id FROM rounds').all().map((r) => Buffer.from(r.round_id).readUInt32BE(28)), [2], 'the round with an entry stays');
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_census').get().n, 3, 'round_census may keep pruned rows (no AFTER DELETE trigger)');
  // With a spoken protocol version and shared root, roundsOfRoot returns only live round 2 and never pruned rounds 1 or 3.
  const dbLive = openStore(':memory:');
  const root = Buffer.alloc(32, 0xaa);
  const vContract = () => { const b = Buffer.alloc(300, 0); b.writeUInt16BE(40, 1); root.copy(b, 237); return b; };
  const put = dbLive.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)');
  for (const n of [1, 2, 3]) put.run(id(n), vContract());
  assert.equal(fillRoundCensusAll(dbLive), 3);
  dbLive.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(50), id(2), Buffer.from([2]));
  assert.equal(pruneUnusedRounds({ db: dbLive, nowMs: 2000, goesAt: () => 1000 }).deleted, 2);
  assert.equal(dbLive.prepare('SELECT count(*) AS n FROM round_census').get().n, 3, 'stale rows remain on disk');
  assert.deepEqual(roundsOfRoot(dbLive, root.toString('hex')).map((r) => Buffer.from(r.round_id).readUInt32BE(28)), [2], 'roundsOfRoot filters out pruned rows');
});

test('the sweep\'s used ids hold no round for its census row, in both readers', async () => {
  const db = storeWith(40);
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900), id(7), Buffer.from([2]));
  const whole = readUsedRounds(db), sliced = await readUsedRoundsSliced(db);
  for (const u of [whole, sliced]) {
    assert.deepEqual([...u.ids], [idKey(id(7))], 'only the round with an entry is used');
    assert.ok(!u.tables.split(',').includes('round_census'));
  }
});

test('the sliced read asks round_census nothing, and reads a marker table without a round_id index row by row', async () => {
  const rounds = 3 * USED_PAGE + 17;
  const db = storeWith(rounds);
  // a marker table of a later build with no index on round_id: a row for every round
  db.exec('CREATE TABLE later_marks (x INTEGER PRIMARY KEY, round_id BLOB NOT NULL)');
  db.exec('INSERT INTO later_marks (round_id) SELECT round_id FROM rounds');
  assert.ok(usedMarkerTables(db).includes('later_marks'));
  const { answer, seen } = await allsOf(() => readUsedRoundsSliced(db));
  assert.equal(answer.ids.size, rounds, 'every marked round is read');
  assert.deepEqual(seen.filter((q) => /FROM round_census\b/.test(q.sql)), [], 'no query of the sweep reads round_census');
  const most = seen.reduce((m, q) => (q.rows > m.rows ? q : m), { rows: 0, sql: '' });
  assert.ok(most.rows <= USED_PAGE, `no query answers more than a page of ${USED_PAGE} rows at once (most: ${most.rows} from ${most.sql})`);
});
