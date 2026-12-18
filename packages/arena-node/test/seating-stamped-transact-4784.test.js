// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A transaction over the seating agent's write-stamped handle (port of wave-3 #314 onto #5233, kanban #4784).
// Wave-3 #314 runs the agent's attempt, certificate and reseat writes in transact(db, ...) (kanban #4932, #4963, #5099); on this line
// that db is writeStamped's wrapper (kanban #5233), which had no isTransaction. A throw inside then left the BEGIN open (no ROLLBACK)
// and a call inside an open transaction began a second one ("cannot start a transaction within a transaction").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { writeStamped } from '../src/seating-agent.js';
import { transact } from '../src/store.js';

const setup = () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('CREATE TABLE t (round_id BLOB NOT NULL, x INTEGER NOT NULL)');
  const stamped = [];
  const db = writeStamped(raw, { stamp: (rid) => stamped.push(rid[0]), stampAll: () => stamped.push('all') });
  return { raw, db, stamped };
};
const rid = (b) => new Uint8Array(32).fill(b);

test('a throw inside transact over the stamped handle rolls back and closes the transaction', () => {
  const { raw, db } = setup();
  assert.throws(() => transact(db, () => {
    db.prepare('INSERT INTO t (round_id, x) VALUES (?, ?)').run(rid(1), 1);
    throw new Error('stop between the writes');
  }), /stop between the writes/);
  assert.equal(raw.isTransaction, false, 'no transaction is left open');
  assert.equal(raw.prepare('SELECT count(*) AS n FROM t').get().n, 0, 'the write inside is rolled back');
  // and the handle takes the next write as its own commit
  transact(db, () => { db.prepare('INSERT INTO t (round_id, x) VALUES (?, ?)').run(rid(2), 2); });
  assert.equal(raw.isTransaction, false);
  assert.equal(raw.prepare('SELECT count(*) AS n FROM t').get().n, 1);
});

test('transact over the stamped handle inside an open transaction joins it', () => {
  const { raw, db } = setup();
  transact(raw, () => {
    transact(db, () => { db.prepare('INSERT INTO t (round_id, x) VALUES (?, ?)').run(rid(3), 3); });
    assert.equal(raw.isTransaction, true, 'still the outer transaction');
  });
  assert.equal(raw.isTransaction, false);
  assert.equal(raw.prepare('SELECT count(*) AS n FROM t').get().n, 1);
});

test('a write inside transact over the stamped handle still stamps its round', () => {
  const { db, stamped } = setup();
  transact(db, () => { db.prepare('INSERT INTO t (round_id, x) VALUES (?, ?)').run(rid(7), 7); });
  assert.ok(stamped.includes(7), 'the round of the write is stamped');
});
