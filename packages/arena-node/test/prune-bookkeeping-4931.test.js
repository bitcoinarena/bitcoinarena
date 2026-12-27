// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4931: a peer's SEEN, a heartbeat, a seating move or a presence certificate is bookkeeping of a round's committee, never a mark
// that someone used the round. Before, these 8 tables were missing from COMMITTEE_TABLES, so one such row kept a never-entered round
// (and every committee and seating row of it) from the prune for good - the mistake of #4192 and #4199 once more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { seatingAgent } from '../src/seating-agent.js';
import { heartbeatAgent } from '../src/heartbeat-agent.js';
import { presenceBook } from '../src/presence-book.js';
import { pruneUnusedRounds, usedMarkerTables, COMMITTEE_TABLES } from '../src/transcript-prune.js';

const BOOKKEEPING = ['seat_seen', 'seat_switched', 'seat_moved', 'seat_lower_stands', 'seat_copies', 'hb_beats', 'hb_heard', 'hb_certs', 'presence_certs'];

// the store as a seat builds it: every table made by the module that owns it
function seatStore() {
  const db = openStore(':memory:');
  const round = { db, pubkey: new Uint8Array(33).fill(2), get: () => null };
  seatingAgent({ round, roster: [], sign: () => new Uint8Array(64), verify: () => true });
  heartbeatAgent({ round, roster: [], sign: () => new Uint8Array(64), verify: () => true });
  presenceBook({ round, roster: [], verify: () => true });
  return db;
}
const id = (n) => Buffer.alloc(32, n);
function addRound(db, n) {
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(n), Buffer.from([n]));
  db.prepare('INSERT INTO seat_seen (round_id, role, seating, node, present, left_out, signature) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id(n), 'settlement', 'aa', 'bb', '[]', '[]', Buffer.alloc(64));
  db.prepare('INSERT INTO seat_switched (round_id, role, seating) VALUES (?, ?, ?)').run(id(n), 'settlement', 'aa');
  db.prepare('INSERT INTO seat_moved (round_id, role) VALUES (?, ?)').run(id(n), 'settlement');
  db.prepare('INSERT INTO seat_lower_stands (round_id, role) VALUES (?, ?)').run(id(n), 'settlement');
  db.prepare('INSERT INTO seat_copies (round_id, role, cert) VALUES (?, ?, ?)').run(id(n), 'settlement', Buffer.from([1]));
  db.prepare('INSERT INTO hb_beats (round_id, slot, node, close_ms, bytes) VALUES (?, 0, ?, 0, ?)').run(id(n), 'bb', Buffer.from([1]));
  db.prepare('INSERT INTO hb_heard (round_id, slot, node, heard, left_out, signature) VALUES (?, 0, ?, ?, ?, ?)').run(id(n), 'bb', '[]', '[]', Buffer.alloc(64));
  db.prepare('INSERT INTO hb_certs (round_id, slot, close_ms, cert) VALUES (?, 0, 0, ?)').run(id(n), Buffer.from([1]));
  db.prepare('INSERT INTO presence_certs (round_id, role, close_ms, cert) VALUES (?, ?, 0, ?)').run(id(n), 'settlement', Buffer.from([1]));
}
const countOf = (db, t, n) => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE round_id = ?`).get(id(n)).c;

test('the bookkeeping tables are committee rows: none marks a round used', () => {
  const db = seatStore();
  const markers = usedMarkerTables(db);
  assert.deepEqual(BOOKKEEPING.filter((t) => markers.includes(t)), [], 'no bookkeeping table is a marker table');
  assert.deepEqual(BOOKKEEPING.filter((t) => !COMMITTEE_TABLES.includes(t)), [], 'each is listed as a committee table');
});

test('a pruned store keeps no row of an unused round in the bookkeeping tables; a used round keeps its rows', () => {
  const db = seatStore();
  addRound(db, 1);                       // unused: only bookkeeping rows
  addRound(db, 2);                       // used: an entry
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(50), id(2), Buffer.from([2]));
  for (const t of BOOKKEEPING) assert.equal(countOf(db, t, 1), 1, `${t}: one row of round 1 before`);
  const p = pruneUnusedRounds({ db, nowMs: 2000, goesAt: () => 1000 });
  assert.equal(p.deleted, 1, 'the unused round goes');
  assert.equal(countOf(db, 'rounds', 1), 0, 'its rounds row is gone');
  assert.deepEqual(Object.fromEntries(BOOKKEEPING.map((t) => [t, countOf(db, t, 1)])), Object.fromEntries(BOOKKEEPING.map((t) => [t, 0])),
    'no row of the unused round is left in them');
  assert.equal(countOf(db, 'rounds', 2), 1, 'the used round stays');
  for (const t of BOOKKEEPING) assert.equal(countOf(db, t, 2), 1, `${t} of the used round stays`);
});
