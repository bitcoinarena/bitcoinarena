// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 longrun-census-1 (P5, long-running state): the seating agent's own tables seat_signed_at (kanban #2501) and seat_reseats
// (kanban #1020) carry a round_id column but are not in transcript-prune.js COMMITTEE_TABLES, so usedMarkerTables counts them as
// "a mark of use". signSeatingOf writes a seat_signed_at row for every round this seat signs a seating for - so every such round,
// nobody ever entered, is "used" for good: its rounds row, signer_nodes, seat_presents, seat_sigs, seat_certs ... are never pruned
// (the #2859 / 2026-10-18 lean-node prune is defeated) and the store grows by every round the seat ever signed, days on end.
// SAFE: the seating agent's own bookkeeping tables never mark a round used; an unused round past its time goes with all its seating rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { usedMarkerTables, pruneUnusedRounds } from '../src/transcript-prune.js';

test('wf1489 q91 longrun-census-1: a round this seat only signed a seating for is pruned once past its time', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB, opened_ms INTEGER)');
  db.exec('CREATE TABLE entries (round_id BLOB, x TEXT)');   // a real marker table
  const secret = new Uint8Array(32).fill(1);
  const round = { db, pubkey: schnorr.getPublicKey(secret), get: () => null };
  seatingAgent({ round, roster: { committeeFor: () => ({ ok: false, why: 'none' }) }, sign: (m) => schnorr.sign(m, secret),
    verify: () => false, fetcher: async () => new Response('', { status: 404 }), nowMs: () => 1000 });
  const markers = usedMarkerTables(db);
  console.log('  marker tables after the seating agent made its schema:', markers.join(', '));
  const ids = [1, 2].map((n) => new Uint8Array(32).fill(n));
  for (const id of ids) {
    db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, ?)').run(id, new Uint8Array(1), 0);
    // what signSeatingOf writes for a seating this seat signs (seating-agent.js: seat_signed, seat_sigs, seat_signed_at)
    db.prepare('INSERT INTO seat_signed (round_id, role, seated, signature) VALUES (?, ?, ?, ?)').run(id, 'game', '[]', new Uint8Array(64));
    db.prepare('INSERT INTO seat_sigs (round_id, role, seating, node, signature) VALUES (?, ?, ?, ?, ?)').run(id, 'game', 'aa', 'bb', new Uint8Array(64));
  }
  // round 2: the seat also kept its signing time, as every signing seat does since #2501
  db.prepare('INSERT INTO seat_signed_at (round_id, role, at) VALUES (?, ?, ?)').run(ids[1], 'game', 1000);
  const r = pruneUnusedRounds({ db, nowMs: 10 ** 13, goesAt: () => 0 });
  const left = db.prepare('SELECT COUNT(*) AS n FROM rounds').get().n;
  console.log(`  pruned ${r.deleted} of 2 unused rounds past their time; rounds left: ${left}`);
  assert.ok(!markers.includes('seat_signed_at'), 'seat_signed_at counted as a mark of use');
  assert.ok(!markers.includes('seat_reseats'), 'seat_reseats counted as a mark of use');
  assert.equal(left, 0, 'an unused round whose seating this seat signed is never pruned');
});
