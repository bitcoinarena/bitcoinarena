// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5165 (from #5163): the window reads of the presence book (presentsIn, proofsOf - absentForPosting's census check) asked
// presence_proofs and hb_beats by close_ms with no index on it: a full table scan of each, every pass, ~32 % of a seat's sqlite time.
// SAFE: the index is made where the tables are made, at start, also on a store that already holds rows from before it; the window
// reads go by it and answer as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presenceBook } from '../src/presence-book.js';

const PRESENTS = 'SELECT node, round_id, role FROM presence_proofs WHERE close_ms > ? AND close_ms <= ? AND (received_ms IS NULL OR received_ms <= close_ms)';
const BEATS = 'SELECT node FROM hb_beats WHERE close_ms > ? AND close_ms <= ?';
const PROOFS = 'SELECT node, bytes FROM presence_proofs WHERE close_ms > ? AND close_ms <= ?';
const BEAT_BYTES = 'SELECT node, bytes FROM hb_beats WHERE close_ms > ? AND close_ms <= ?';

const plan = (db, sql) => db.prepare('EXPLAIN QUERY PLAN ' + sql).all(0, 1).map((r) => r.detail).join(' | ');
const seat = (db) => ({ db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: () => null, now: () => 2_000_000 });

test('the presence book reads presence_proofs and hb_beats by close_ms through an index, not a scan (kanban #5165)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state INTEGER, opened_ms INTEGER)');
  presenceBook({ round: seat(db), roster: {}, verify: () => false });
  const idx = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name IN ('presence_proofs_by_close', 'hb_beats_by_close') ORDER BY name").all();
  assert.deepEqual(idx.map((r) => `${r.tbl_name}.${r.name}`), ['hb_beats.hb_beats_by_close', 'presence_proofs.presence_proofs_by_close']);
  for (const sql of [PRESENTS, BEATS, PROOFS, BEAT_BYTES]) {
    const p = plan(db, sql);
    assert.doesNotMatch(p, /\bSCAN\b/, `${sql} scans: ${p}`);
    assert.match(p, /_by_close/, `${sql} does not use the close index: ${p}`);
  }
  // the hot reads of presentsIn are answered from the index alone
  assert.match(plan(db, PRESENTS), /COVERING INDEX presence_proofs_by_close/);
  assert.match(plan(db, BEATS), /COVERING INDEX hb_beats_by_close/);
});

test('a store from before the index gets it at start, and the window reads answer as before (kanban #5165)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state INTEGER, opened_ms INTEGER)');
  // the tables as a seat before #5165 holds them, with rows
  db.exec(`CREATE TABLE presence_proofs (node TEXT NOT NULL, round_id BLOB NOT NULL, role TEXT NOT NULL, close_ms INTEGER NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY (node, round_id, role));
    ALTER TABLE presence_proofs ADD COLUMN received_ms INTEGER;
    CREATE TABLE hb_beats (round_id BLOB NOT NULL, slot INTEGER NOT NULL, node TEXT NOT NULL, close_ms INTEGER NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY (round_id, slot, node));`);
  const putP = db.prepare('INSERT INTO presence_proofs (node, round_id, role, close_ms, bytes, received_ms) VALUES (?, ?, ?, ?, ?, ?)');
  const putB = db.prepare('INSERT INTO hb_beats (round_id, slot, node, close_ms, bytes) VALUES (?, ?, ?, ?, ?)');
  const rid = (i) => { const b = Buffer.alloc(32); b.writeUInt32BE(i); return b; };
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i++) {
    putP.run(`p${i % 50}`, rid(i), i % 2 ? 'game' : 'pool', 1000 * i, Buffer.alloc(300, 1), i % 7 === 0 ? 1000 * i + 1 : (i % 5 === 0 ? null : 1000 * i - 1));
    putB.run(rid(i), i % 3, `b${i % 40}`, 1000 * i, Buffer.alloc(300, 2));
  }
  db.exec('COMMIT');
  const read = () => [PRESENTS, BEATS, PROOFS, BEAT_BYTES].map((sql) =>
    db.prepare(sql).all(500_000, 1_700_000).map((r) => JSON.stringify(Object.values(r).map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)))).sort());
  const before = read();
  assert.match(plan(db, BEATS), /SCAN hb_beats/, 'the store from before scans');
  presenceBook({ round: seat(db), roster: {}, verify: () => false });
  assert.doesNotMatch(plan(db, PRESENTS) + plan(db, BEATS), /\bSCAN\b/);
  assert.deepEqual(read(), before, 'the window reads answer the same rows');
  assert.ok(before[0].length > 0 && before[1].length > 0);
  // a second start finds the index there and leaves it
  presenceBook({ round: seat(db), roster: {}, verify: () => false });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name LIKE '%_by_close'").get().n, 2);
});
