// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ONE TRANSACTION HELPER (kanban #4932, #4940, #4948): store.js transact(db, fn, { durable }) commits fn's rows together or none of
// them; a ROLLBACK that throws never replaces the error that caused it; `durable` commits the outer transaction at synchronous = FULL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, transact } from '../src/store.js';

const store = () => { const db = openStore(':memory:'); db.exec('CREATE TABLE t (k INTEGER PRIMARY KEY)'); return db; };
const keys = (db) => db.prepare('SELECT k FROM t ORDER BY k').all().map((r) => r.k);
const put = (db, k) => db.prepare('INSERT INTO t (k) VALUES (?)').run(k);
const level = (db) => Number(Object.values(db.prepare('PRAGMA synchronous').get())[0]);

test('transact: every row commits together and fn\'s value is returned', () => {
  const db = store();
  assert.equal(transact(db, () => { put(db, 1); put(db, 2); return 'done'; }), 'done');
  assert.deepEqual(keys(db), [1, 2]);
  assert.equal(db.isTransaction, false);
});

test('transact: a throw between two writes rolls the first back and rethrows the same error', () => {
  const db = store();
  const cause = new Error('between the writes');
  assert.throws(() => transact(db, () => { put(db, 1); throw cause; }), (e) => e === cause);
  assert.deepEqual(keys(db), []);
  assert.equal(db.isTransaction, false);
});

test('transact: inside a caller\'s transaction it joins it, and the caller\'s rollback takes its rows', () => {
  const db = store();
  db.exec('BEGIN');
  transact(db, () => put(db, 1));
  assert.equal(db.isTransaction, true, 'the caller\'s transaction is still open');
  db.exec('ROLLBACK');
  assert.deepEqual(keys(db), []);
});

test('transact: a ROLLBACK that throws does not hide the cause; the rollback error is attached to it', () => {
  const db = store();
  const exec = db.exec.bind(db);
  db.exec = (sql) => { if (sql === 'ROLLBACK') { exec(sql); throw new Error('the rollback failed too'); } return exec(sql); };
  const cause = new Error('the real cause');
  assert.throws(() => transact(db, () => { put(db, 1); throw cause; }), (e) => e === cause && /the rollback failed too/.test(e.rollbackError.message));
});

test('transact: a transaction SQLite already rolled back rethrows the cause', () => {
  const db = store();
  db.exec(`CREATE TRIGGER rb BEFORE INSERT ON t WHEN NEW.k = 2 BEGIN SELECT RAISE(ROLLBACK, 'the real cause'); END`);
  assert.throws(() => transact(db, () => { put(db, 1); put(db, 2); }), /the real cause/);
  assert.deepEqual(keys(db), []);
});

test('transact durable: the transaction runs at FULL and the store is NORMAL again after it; not durable it stays NORMAL', () => {
  const db = store();
  assert.equal(level(db), 1);
  assert.equal(transact(db, () => level(db), { durable: true }), 2);
  assert.equal(level(db), 1);
  assert.equal(transact(db, () => level(db)), 1);
  assert.throws(() => transact(db, () => { throw new Error('x'); }, { durable: true }), /x/);
  assert.equal(level(db), 1, 'NORMAL again after a throw too');
});

test('transact: an async fn is refused before anything commits', () => {
  const db = store();
  assert.throws(() => transact(db, async () => { put(db, 1); }), /synchronous/);
  assert.deepEqual(keys(db), []);
});
