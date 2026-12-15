// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A WRITE OF SEVERAL ROWS LANDS WHOLE OR NOT AT ALL (kanban #4932): each path below writes two or more rows; a trigger makes the
// second write throw, and nothing of the first may stay. Before the transact helper each row was its own autocommit and the first stood.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x11);
const round = () => new Round(openStore(':memory:'), () => 1_790_000_000_000, { plugins: HOSTED });
const failOn = (db, table, op = 'INSERT') => db.exec(`CREATE TRIGGER fail_${table} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'injected between the writes'); END`);
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('#4932 keepServedFileProof: a throw at the proof row leaves no tuple row behind', () => {
  const r = round();
  failOn(r.db, 'served_file_proofs');
  assert.throws(() => r.keepServedFileProof({ tupleSig: 'ab'.repeat(64), nodePubkey: b32(2), proofId: b32(3), bytes: Uint8Array.from([1, 2]),
    signedMs: 1, slashable: true, paid: false }), /injected/);
  assert.equal(count(r.db, 'served_file_tuples'), 0, 'the tuple row rolled back with the proof row');
  r.db.exec('DROP TRIGGER fail_served_file_proofs');
  assert.deepEqual(r.keepServedFileProof({ tupleSig: 'ab'.repeat(64), nodePubkey: b32(2), proofId: b32(3), bytes: Uint8Array.from([1, 2]),
    signedMs: 1, slashable: true, paid: false }).fresh, true, 'and the same proof is kept fresh afterwards');
});

test('#4932 putFedLockSplit: a throw at the second federation leaves no first one', () => {
  const r = round();
  r.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON fed_lock_split WHEN NEW.federation_id = 'fb' BEGIN SELECT RAISE(ABORT, 'injected between the writes'); END`);
  assert.throws(() => r.putFedLockSplit(RID, ['fa', 'fb']), /injected/);
  assert.deepEqual(r.fedLockSplitOf(RID), [], 'the split is written whole or not at all');
});

test('#4932 pinHandout: a throw at the lock row leaves the outpoint unpinned', () => {
  const r = round();
  failOn(r.db, 'handout_locks');
  assert.throws(() => r.pinHandout(b32(5), RID, `${'aa'.repeat(32)}:0`), /injected/);
  assert.equal(count(r.db, 'handout_lock_outpoints'), 0, 'the outpoint row rolled back with the lock row');
});

test('#4932 putSeriesPublication: a throw at the proof row leaves no publication row', () => {
  const r = round();
  failOn(r.db, 'series_publication_proofs');
  assert.throws(() => r.putSeriesPublication(b32(6), { txid: 'bb'.repeat(32), feeSats: 500n, tx: '00', parents: [] }), /injected/);
  assert.equal(count(r.db, 'series_publications'), 0, 'the publication row rolled back with its proof');
});

test('#4932 putNamedBatch: a throw at the standing row leaves no history row', () => {
  const r = round();
  failOn(r.db, 'named_batches');
  assert.throws(() => r.putNamedBatch({ roundId: RID, bodyId: 'cc'.repeat(32), txid: 'dd'.repeat(32), signers: [], signatures: [], slots: [] }), /injected/);
  assert.equal(count(r.db, 'named_batch_txids'), 0, 'the history row rolled back with the standing one');
});
