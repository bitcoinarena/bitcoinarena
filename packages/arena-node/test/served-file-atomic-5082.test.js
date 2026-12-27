// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5082: keepServedFileProof writes the relay copy, the tuple and the proof row in one commit, and a tuple first kept as
// recorded only stands for the slash once a later judgement finds it slashable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const round = () => new Round(openStore(':memory:'), () => 1_790_000_000_000, { plugins: HOSTED });
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const keep = (r, over = {}) => r.keepServedFileProof({ tupleSig: 'cd'.repeat(64), nodePubkey: b32(2), proofId: b32(3), bytes: Uint8Array.from([7, 8, 9]),
  signedMs: 1, slashable: false, ...over });

test('#5082 the relay copy is kept with the proof row, and rolls back with it', () => {
  const r = round();
  r.db.exec(`CREATE TRIGGER fail_proofs BEFORE INSERT ON served_file_proofs BEGIN SELECT RAISE(ABORT, 'injected between the writes'); END`);
  assert.throws(() => keep(r, { slashable: true }), /injected/);
  assert.equal(count(r.db, 'relayed'), 0, 'no relay copy without its proof row');
  assert.equal(count(r.db, 'served_file_tuples'), 0, 'no tuple without its proof row');
  r.db.exec('DROP TRIGGER fail_proofs');
  assert.equal(keep(r, { slashable: true }).fresh, true);
  const got = r.relayGet(Buffer.from(b32(3)));
  assert.ok(got, 'the slash starter can read the bytes of a kept proof');
  assert.deepEqual([...got], [7, 8, 9]);
});

test('#5082 a tuple kept as recorded only stands for the slash once judged slashable', () => {
  const r = round();
  assert.equal(keep(r, { slashable: false }).fresh, true);
  assert.equal(r.servedFileProofs({ slashableOnly: true }).length, 0, 'recorded only at first sight');
  assert.equal(keep(r, { slashable: true }).fresh, false, 'the same tuple again is not fresh');
  assert.equal(r.servedFileProofs({ slashableOnly: true }).length, 1, 'now offered to the slash starter');
  assert.equal(keep(r, { slashable: false }).fresh, false);
  assert.equal(r.servedFileProofs({ slashableOnly: true }).length, 1, 'never lowered by a later judgement');
});

// kanban #6683: the relay copy of a served-file proof counts in the slash share, against its node, and what one node's proofs may take is bounded
test('#6683 a served-file proof counts in the slash share alone, a tuple held already adds nothing, and one node has a bounded share', () => {
  const r = round(), most = { node: 1000, all: 100_000, since: 0 };
  assert.equal(keep(r, { most }).fresh, true);
  assert.equal(r.relayedTranscriptBytes(), 0, 'nothing taken from the transcripts\' share');
  const one = r.relayedSlashBytes({ accused: Buffer.from(b32(2)) });
  assert.ok(one > 0, 'counted against its node');
  const again = keep(r, { most, proofId: b32(4), bytes: new Uint8Array(500) });
  assert.equal(again.fresh, false);
  assert.equal(count(r.db, 'relayed'), 1, 'other bytes for a tuple held already are not stored');
  assert.equal(r.relayedSlashBytes(), one);
  const big = keep(r, { most, tupleSig: 'ee'.repeat(64), proofId: b32(5), bytes: new Uint8Array(2000) });
  assert.match(big.full, /against that node/);
  assert.equal(count(r.db, 'relayed'), 1);
  assert.equal(count(r.db, 'served_file_proofs'), 1);
  assert.match(keep(r, { most: { ...most, all: one }, tupleSig: 'ef'.repeat(64), proofId: b32(6) }).full, /share of its store/);
  assert.equal(keep(r, { most, tupleSig: 'fa'.repeat(64), proofId: b32(7) }).fresh, true, 'inside both bounds it is kept');
});
