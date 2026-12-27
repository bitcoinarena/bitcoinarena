// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104: a stall made by one statement of the store is named by the statement's text, never by its values
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { nameStatements, heldRecently } from '../src/slow.js';

test('a statement that holds the loop is in the ring by its text; a quick one is not, and every answer is as before', () => {
  const plain = new DatabaseSync(':memory:');
  nameStatements(); nameStatements();   // twice is once
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (n INTEGER, s TEXT)');
  const wait = (ms) => { const until = performance.now() + ms; while (performance.now() < until); return 1; };
  for (const d of [db, plain]) d.function('wait', wait);
  assert.equal(db.prepare('INSERT INTO t (n, s) VALUES (?, ?)').run(1, 'secret-value').changes, 1);
  db.prepare('INSERT INTO t (n, s) VALUES (?, ?)').run(2, 'b');
  assert.deepEqual({ ...db.prepare('SELECT n FROM t WHERE s = ?').get('b') }, { n: 2 });
  assert.equal(heldRecently().filter((r) => r.label.startsWith('statement')).length, 0, 'quick ones say nothing');
  db.prepare('SELECT wait(40)   AS w,\n n FROM t WHERE s = ?').all('secret-value');
  assert.deepEqual([...db.prepare('SELECT n, wait(30 + n) AS w FROM t').iterate()].map((r) => r.n), [1, 2]);
  for (const r of db.prepare('SELECT n FROM t ORDER BY n').iterate()) { assert.equal(r.n, 1); break; }   // left early, as before
  assert.throws(() => db.prepare('INSERT INTO t (n) VALUES (?)').run(1, 2, 3));
  db.exec('UPDATE t SET n = n + wait(25) - 1');
  const said = heldRecently().filter((r) => r.label.startsWith('statement')).map((r) => r.label);
  assert.ok(said.includes('statement "SELECT wait(40) AS w, n FROM t WHERE s = ?"'), said.join(' | '));
  assert.equal(said.filter((l) => l.includes('wait(30 + n)')).length, 2, 'each step of an iterator is one stretch');
  assert.ok(said.some((l) => l.includes('UPDATE t SET')));
  assert.ok(!said.some((l) => l.includes('secret-value')));
});
