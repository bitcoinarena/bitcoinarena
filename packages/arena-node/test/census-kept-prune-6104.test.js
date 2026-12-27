// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104: the prune of the kept censuses reads the rows that go, not the body of every census that stays - with the same rows left as the
// statement it replaces, over blocks, reorgs, a census kept again, a restart and other kinds of rows beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneCensusKept, CENSUS_PRUNE_MOST } from '../src/census-kept-prune.js';

const DAY = 86400000, KEEP = 3 * DAY;
const TABLE = 'CREATE TABLE IF NOT EXISTS census_kept (key TEXT PRIMARY KEY, body TEXT NOT NULL, kept_ms INTEGER NOT NULL)';   // store.js
const oldPrune = (db, before) => Number(db.prepare("DELETE FROM census_kept WHERE key LIKE 'chain:%' AND kept_ms < ?").run(before).changes);
const keep = (db, key, body, ms) => db.prepare('INSERT OR REPLACE INTO census_kept (key, body, kept_ms) VALUES (?, ?, ?)').run(key, body, ms);
const rowsOf = (db) => db.prepare('SELECT key, body, kept_ms FROM census_kept ORDER BY key').all().map((r) => ({ ...r }));
const file = (name) => join(mkdtempSync(join(tmpdir(), 'census-kept-')), name);

test('the same rows stay as with the old statement: blocks, reorgs, a census kept again, a restart, other kinds beside them', () => {
  const paths = [file('old.db'), file('new.db')];
  let [a, b] = paths.map((p) => { const d = new DatabaseSync(p); d.exec(TABLE); return d; });
  let seed = 6104; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const chain = [];   // the hash name each height has now
  let now = 1.7e12, gone = 0, reorgs = 0, again = 0;
  for (let i = 0; i < 1500; i++) {
    now += rnd(30) === 0 ? 5 * 3600000 : rnd(20) * 60000;
    if (rnd(12) === 0 && chain.length > 4) { const depth = 1 + rnd(3); for (let d = 1; d <= depth; d++) chain[chain.length - d] = `h${i}-${d}`; reorgs++; }   // another branch: its blocks are other keys
    else chain.push(`h${i}`);
    const writes = [];
    for (let d = 1; d <= Math.min(3, chain.length); d++) for (const kind of ['ballot', 'censuskey'])
      if (d === 1 || rnd(4) === 0) { writes.push([`chain:${kind}:net:${chain.length - d}:${chain[chain.length - d]}`, `${kind}${i}`]); if (d > 1) again++; }
    if (rnd(3) === 0) writes.push([`series:${i}`, 's']);
    if (rnd(3) === 0) writes.push([`beacon:${i}`, 'b']);
    if (rnd(40) === 0) writes.push([`chaim:${i}`, 'x'], [`chain;${i}`, 'y'], [`chain${i}`, 'z']);   // beside the range
    for (const [k, v] of writes) {
      for (const d of [a, b]) keep(d, k, v, now);
      if (!k.startsWith('chain:')) continue;
      const went = oldPrune(a, now - KEEP);
      assert.equal(pruneCensusKept(b, 'chain:', now - KEEP, { nowMs: now, most: 1000 }), went, `step ${i}`);
      gone += went;
    }
    if (i % 100 === 99) {
      if (i % 300 === 299) { for (const d of [a, b]) d.close(); [a, b] = paths.map((p) => new DatabaseSync(p)); }
      assert.deepEqual(rowsOf(b), rowsOf(a), `step ${i}`);
    }
  }
  assert.deepEqual(rowsOf(b), rowsOf(a));
  assert.ok(gone > 500 && reorgs > 50 && again > 500, `${gone} gone, ${reorgs} reorgs, ${again} kept again`);
  a.close(); b.close();
});

test('the body of a census that stays is not read: with its pages broken in the file the prune still deletes the old ones', () => {
  const path = file('broken.db');
  let db = new DatabaseSync(path); db.exec(`PRAGMA journal_mode = DELETE; ${TABLE}`);
  const now = 1.7e12, body = (i) => `<row${String(i).padStart(4, '0')}>`.repeat(8000);   // 72 KB, some 17 pages each
  for (let i = 0; i < 40; i++) keep(db, `chain:ballot:net:${i}:h${i}`, body(i), i < 5 ? now - KEEP - 1000 + i : now - 40000 + i);
  const page = db.prepare('PRAGMA page_size').get().page_size;
  db.close();
  // the chain of pages of every census that stays, but the oldest of them (the one row that says where the prune ends), is cut
  const bytes = readFileSync(path); let cut = 0;
  for (let i = 6; i < 40; i++) for (let p = 1; p * page < bytes.length; p++) {
    const at = p * page, text = bytes.subarray(at + 4, at + page).toString('latin1');
    if (bytes[at] === 0 && text.includes(`<row${String(i).padStart(4, '0')}>`)) {   // an overflow page: its first four bytes name the next one
      bytes.writeUInt32BE(0, at); cut++; }
  }
  assert.ok(cut > 34 * 10, `${cut} pages cut`);
  writeFileSync(path, bytes);
  db = new DatabaseSync(path);
  assert.throws(() => oldPrune(db, now - KEEP), /malformed/, 'the old statement reads the body of every census kept');
  assert.equal(pruneCensusKept(db, 'chain:', now - KEEP, { nowMs: now }), 5);
  assert.deepEqual(db.prepare('SELECT key FROM census_kept ORDER BY rowid LIMIT 1').get().key, 'chain:ballot:net:5:h5');
  assert.equal(pruneCensusKept(db, 'chain:', now - KEEP, { nowMs: now }), 0);
  db.close();
});

test('what it reads: the index of the key, and at most one row that stays', () => {
  const db = new DatabaseSync(':memory:'); db.exec(TABLE);
  const now = 1.7e12;
  for (let i = 0; i < 300; i++) keep(db, `chain:sum:net:${i}`, 'b', i < 3 ? now - KEEP - 1 : now - 1000);
  const asked = []; let rowsRead = 0;
  const seen = { prepare: (sql) => { asked.push(sql); const s = db.prepare(sql); return { all: (...x) => s.all(...x), run: (...x) => s.run(...x), get: (...x) => { rowsRead++; return s.get(...x); } }; } };
  assert.equal(pruneCensusKept(seen, 'chain:', now - KEEP, { nowMs: now }), 3);
  assert.equal(rowsRead, 4, 'the three that go and the first that stays');
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).all('chain:', 'chain;', 32).map((r) => r.detail).join(' | ');
  assert.match(plan, /SEARCH census_kept USING COVERING INDEX/); assert.doesNotMatch(plan, /SCAN census_kept/);
  assert.match(db.prepare("EXPLAIN QUERY PLAN DELETE FROM census_kept WHERE key LIKE 'chain:%' AND kept_ms < 1").all().map((r) => r.detail).join(), /SCAN census_kept/, 'the statement it replaces');
  db.close();
});

test('a backlog goes over several passes, and a row kept under a clock that was ahead holds back none behind it', () => {
  const db = new DatabaseSync(':memory:'); db.exec(TABLE);
  const now = 1.7e12, n = CENSUS_PRUNE_MOST * 2 + 5;
  keep(db, 'chain:ahead', 'b', now + 30 * DAY);
  for (let i = 0; i < n; i++) keep(db, `chain:${i}`, 'b', now - KEEP - 1);
  keep(db, 'chain:new', 'b', now);
  let passes = 0, gone = 0;
  for (;;) { const went = pruneCensusKept(db, 'chain:', now - KEEP, { nowMs: now }); if (!went) break; assert.ok(went <= CENSUS_PRUNE_MOST); gone += went; passes++; }
  assert.equal(gone, n); assert.equal(passes, 3);
  assert.deepEqual(rowsOf(db).map((r) => r.key), ['chain:ahead', 'chain:new']);
  db.close();
});

test('the seat prunes its kept censuses with it, and no statement asks kept_ms of every one', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(src, /pruneCensusKept\(db, 'chain:', Date\.now\(\) - 3 \* 86400000\)/);
  assert.doesNotMatch(src, /DELETE FROM census_kept WHERE key LIKE/);
});
