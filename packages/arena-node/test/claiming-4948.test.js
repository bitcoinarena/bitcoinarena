// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { LockSettlement } from '../src/settlement.js';

test('#4948 one durable commit for all locks before the settlement ack', async (t) => {
  const db = openStore();
  t.after(() => db.close());
  const round = new Round(db);
  const seat = new LockSettlement(round);
  const roundId = new Uint8Array(32);
  const claims = Array.from({ length: 10 }, (_, outIdx) => ({ outpoint: { txid: roundId, outIdx } }));
  seat.message = async () => ({ ok: true, txid: 'ab'.repeat(32), claims, contract: { protocolVersion: 22 }, ackTable: { roundId, rows: [] } });
  const exec = db.exec.bind(db);
  let commits = 0;
  db.exec = (sql) => {
    if (sql === 'COMMIT' && db.prepare('PRAGMA synchronous').get().synchronous === 2) commits++;
    return exec(sql);
  };
  assert.equal((await seat.ack(roundId)).ok, true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM lock_fates').get().n, claims.length);
  assert.equal(commits, 1);
});

test('#4948 a conflict on the last lock rolls back earlier claims and refuses the ack', async (t) => {
  const db = openStore();
  t.after(() => db.close());
  const round = new Round(db);
  const seat = new LockSettlement(round);
  const roundId = new Uint8Array(32);
  const claims = [0, 1].map((outIdx) => ({ outpoint: { txid: roundId, outIdx } }));
  seat.message = async () => ({ ok: true, txid: 'ab'.repeat(32), claims, contract: { protocolVersion: 22 }, ackTable: { roundId, rows: [] } });
  const put = round.putLockFate.bind(round);
  round.putLockFate = (row) => !row.outpoint.endsWith(':1') && put(row);
  assert.equal((await seat.ack(roundId)).ok, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM lock_fates').get().n, 0);
});

test('#4948 each scope uses the caller’s durability choice for the same row state', (t) => {
  const db = openStore();
  t.after(() => db.close());
  const round = new Round(db);
  db.exec('PRAGMA foreign_keys = OFF');
  const bytes = new Uint8Array(32);
  const row = { roundId: bytes, entryId: bytes, federation: 'ab'.repeat(32), txid: 'cd'.repeat(32),
    message: bytes, signature: new Uint8Array(64), state: 'SUBMITTING', why: 'test' };
  const exec = db.exec.bind(db);
  let switches = 0;
  db.exec = (sql) => {
    if (sql === 'PRAGMA synchronous = FULL') switches++;
    return exec(sql);
  };
  for (const put of ['putLockSettlement', 'putFedLockSettlement', 'putLateLockSettlement']) {
    switches = 0;
    round[put]({ ...row, durable: false });
    assert.equal(switches, 0, put);
    round[put]({ ...row, durable: true });
    assert.equal(switches, 1, put);
  }
});
