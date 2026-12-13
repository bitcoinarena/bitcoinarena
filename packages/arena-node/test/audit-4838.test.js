// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4838 - wf20 f0-seat-settle-1 (attack audit, one malicious seat): THE FALLBACK CLAIM'S NODE ROW IS READ FROM EACH SEAT'S OWN ARRIVAL TIME.
// fallback-inputs.js says "nothing fetched, so every seat that holds the round's data reads the same" - but the node row (fallbackEligible)
// is decided by the local seen_ms of a seat's signed result / FINAL signature. One malicious seat M hands its own signed result to three
// honest seats just before final_after + 60 s and to the other three just after (or lets them pull it from a peer later). All six honest
// seats then hold THE SAME signed data, yet three read M eligible and three read it quiet (its share to the reserves): two fallback
// bodies, two txids, "rebuilt settlement X, not Y" at every ask, and no side reaches the signers the fallback needs.
// SAFE: two seats holding the same signed results for the round compute the same fallback inputs (eligible set and entries).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';
import { fallbackInputs } from '../src/fallback-inputs.js';

const key = (i) => { const secret = taggedHash('TEST/wf20-fi', Uint8Array.of(i)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const seats = Array.from({ length: 7 }, (_, i) => key(i));
const rid = taggedHash('TEST/wf20-fi-round', Uint8Array.of(1));
const eid = (i) => taggedHash('TEST/wf20-fi-entry', Uint8Array.of(i));
const player = (i) => taggedHash('TEST/wf20-fi-player', Uint8Array.of(i));

function store() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE entry_finals (round_id BLOB, entry_id BLOB, run_id TEXT, final_after_ms INTEGER, on_rerun INTEGER, at_ms INTEGER);
    CREATE TABLE results (round_id BLOB, entry_id BLOB, node_pubkey BLOB, result_id BLOB, bytes BLOB, seen_ms INTEGER);
    CREATE TABLE final_sigs (round_id BLOB, entry_id BLOB, run_id BLOB, signer_pubkey BLOB, bytes BLOB, seen_ms INTEGER);`);
  return db;
}
const signedKept = new Map();
const signed = (seat, entry) => {
  const k = `${seat}:${entry}`; if (signedKept.has(k)) return signedKept.get(k);
  const body = encodePlayerResult({ roundId: rid, playerPubkey: player(entry), outcome: 'DELIVERED', score: 5, transcriptHash: new Uint8Array(32).fill(9), simCoreHash: new Uint8Array(32).fill(8), nodePubkey: seats[seat].pub });
  const out = Buffer.from(joinSignedResult(body, schnorr.sign(taggedHash('TEST', body), seats[seat].secret)));
  signedKept.set(k, out); return out;
};
const put = (db, seat, entry, seenMs) => db.prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?)')
  .run(Buffer.from(rid), Buffer.from(eid(entry)), Buffer.from(seats[seat].pub), Buffer.alloc(32), signed(seat, entry), seenMs);

test('wf20 f0-seat-settle-1: two honest seats holding the same signed results build the same fallback inputs', () => {
  const FA = 1_000_000;
  const M = 6;   // the malicious seat
  const a = store(), b = store();
  for (const db of [a, b]) for (const s of [0, 1, 2, 3, 4, 5]) put(db, s, 0, FA + 1000);   // every honest seat's result, in time, everywhere
  // M's one signed result: at seat A 1 s before final_after + 60 s, at seat B 1 s after (handed there late by M, or pulled from A)
  put(a, M, 0, FA + 59_000);
  put(b, M, 0, FA + 61_000);
  const entries = [{ entryId: eid(0), pubkey: player(0), outcome: 'DELIVERED', score: 5 }];
  const contract = { nodes: seats.map((s) => s.pub) };
  const atA = fallbackInputs({ db: a, roundIdBytes: rid, contract, entries, finalAfterMs: FA });
  const atB = fallbackInputs({ db: b, roundIdBytes: rid, contract, entries, finalAfterMs: FA });
  // the same signed data at both seats
  const rows = (db) => db.prepare('SELECT node_pubkey, bytes FROM results ORDER BY node_pubkey').all().map((r) => toHex(new Uint8Array(r.bytes)));
  assert.deepEqual(rows(a), rows(b), 'both seats hold the same signed results');
  assert.deepEqual([...atA.eligible].sort(), [...atB.eligible].sort(),
    `same signed data, different fallback node rows: seat A pays seat ${M} (${atA.eligible.has(toHex(seats[M].pub))}), seat B pays its share to the reserves (${atB.eligible.has(toHex(seats[M].pub))}) - the fallback bodies differ, one seat's timing splits the honest seats`);
});
