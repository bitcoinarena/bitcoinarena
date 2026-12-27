// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7631: the first close with receipts after a start read every row of signer_nodes for its distinct keys. The keys are kept in their own small table: written with each row by a trigger, the rows from before read
// once in steps - and until those are read, a key that is not found is not called a stranger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { onCommitteeHere, fillCommitteeKeys, startCommitteeKeysFill } from '../src/committee-keys.js';
import { usedMarkerTables } from '../src/transcript-prune.js';

const key = () => { const sk = schnorr.utils.randomSecretKey(); return { sk, pk: schnorr.getPublicKey(sk) }; };
const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); return b; };
const receiptOf = ({ sk, pk }, n = 1) => { const r = { checkpointId: Uint8Array.from(id(0xee000000 + n)), receivedAtMs: 1n, nodePubkey: pk }; return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), sk)); };
const answer = (round, bytes) => { try { round.takeReceipt(bytes); return 'taken'; } catch (e) { return e.message; } };
/** A store as the tree before this one left it: `rows` signer_nodes rows and none of the new tables. */
function oldStore(rows) {
  const path = join(mkdtempSync(join(tmpdir(), 'keys-7631-')), 'node.db'), db = openStore(path);
  db.exec('DROP TRIGGER IF EXISTS committee_keys_add; DROP TABLE IF EXISTS committee_keys; DROP TABLE IF EXISTS committee_keys_fill');
  const put = db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  db.exec('BEGIN'); rows.forEach((pk, n) => put.run(id(n), pk)); db.exec('COMMIT'); db.close();
  return path;
}
/** The statements a call prepares or runs that read signer_nodes with no bound on its rows. */
function wholeReads(db, call) {
  const seen = [], prepare = db.prepare;
  db.prepare = function (sql) { if (/FROM signer_nodes/.test(sql) && !/WHERE|LIMIT|MAX\(rowid\)/.test(sql)) seen.push(sql); return prepare.call(this, sql); };
  try { call(); } finally { db.prepare = prepare; }
  return seen;
}

test('#7631 the doors that ask for a node\'s key read no whole table, at an old store and a new one', () => {
  const first = key(), last = key(), stranger = key(), db = openStore(oldStore([first.pk, ...Array(40).fill(0).map(() => last.pk)])), round = new Round(db);
  let said; const reads = wholeReads(db, () => { said = [answer(round, receiptOf(last)), answer(round, receiptOf(stranger)), round.knowsNodeKey(first.pk)]; });
  assert.deepEqual(reads, []);
  // nothing of the rows from before is read yet: no key is judged a stranger's, and the receipt's signature is still checked
  assert.match(said[0], /has not got/); assert.match(said[1], /has not got/); assert.equal(said[2], null);
  const forged = receiptOf(last, 2); forged[forged.length - 1] ^= 1;
  assert.match(answer(round, forged), /does not verify/);
  // the newest rows come first
  assert.deepEqual(fillCommitteeKeys(db, { rows: 10 }), { looked: 10, left: 32, more: true });
  assert.equal(onCommitteeHere(db, last.pk), true);
  assert.equal(onCommitteeHere(db, first.pk), null);
  db.close();
});

test('#7631 the steps go on where a restart cut them, end by themselves, and then a stranger is one', () => {
  const first = key(), last = key(), stranger = key(), path = oldStore([first.pk, ...Array(24).fill(last.pk)]);
  let db = openStore(path);
  fillCommitteeKeys(db, { rows: 10 }); db.close();
  db = openStore(path); const round = new Round(db), due = [], log = [];
  startCommitteeKeysFill(db, { rows: 10, setTimer: (f) => { due.push(f); return due.length; }, log: (l) => log.push(l) });
  let steps = 0; while (due.length) { due.shift()(); steps++; }
  assert.equal(steps, 2, '15 rows left, 10 a step, and no timer after the last');
  assert.match(log.join(), /15 row\(s\)/);
  assert.equal(round.knowsNodeKey(first.pk), true); assert.equal(round.knowsNodeKey(stranger.pk), false);
  assert.match(answer(round, receiptOf(stranger)), /signed by no committee member/);
  assert.match(answer(round, receiptOf(first)), /has not got/);
  // a round recorded now, and one an older tree writes (it knows no such table), are known at once; a key outlives its rounds
  const mine = key(), older = key();
  round.recordSignerNodes(Uint8Array.from(id(900)), [mine.pk]);
  db.prepare('INSERT OR IGNORE INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(id(901), older.pk);
  db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(id(902), older.pk);
  db.exec('DELETE FROM signer_nodes');
  assert.equal(round.knowsNodeKey(mine.pk), true); assert.equal(round.knowsNodeKey(older.pk), true);
  assert.ok(!usedMarkerTables(db).some((t) => /^committee_keys/.test(t)));
  db.close();
  // rows deleted under the steps: the rest is found all the same
  const gaps = openStore(oldStore([first.pk, ...Array(24).fill(last.pk)]));
  fillCommitteeKeys(gaps, { rows: 5 }); gaps.exec('DELETE FROM signer_nodes WHERE rowid BETWEEN 2 AND 23');
  while (fillCommitteeKeys(gaps, { rows: 5 }).more);
  assert.equal(onCommitteeHere(gaps, first.pk), true); assert.equal(onCommitteeHere(gaps, stranger.pk), false);
  gaps.close();
});

test('#7631 a new store knows its keys from the first row', () => {
  const db = openStore(':memory:'), round = new Round(db), a = key();
  assert.equal(round.knowsNodeKey(a.pk), false);
  round.recordSignerNodes(Uint8Array.from(id(1)), [a.pk]);
  assert.equal(round.knowsNodeKey(a.pk), true);
});
