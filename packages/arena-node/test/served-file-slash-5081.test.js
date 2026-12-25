// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5081 (review of #4894, served-file finding 6): the seat's own reading of a SERVED_FOREIGN_FILE slash (servedFileSlashOf in server.js).
// (a) The proof row was looked up by loading the newest 500 proofs and find() by hex: once more than 500 proofs are kept, an older slash no longer
//     stands here - every claim of its affected players is refused and GET /slash-payout answers 404.
// (b) A hold whose value was not read yet (hold_value NULL) stood with an escrow of 0: the seat signed a payout list that pays nobody.
// Safe behaviour: the proof row is read by its key; a slash whose escrow is not known does not stand yet (no signed list).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';

const hex = (b) => Buffer.from(b).toString('hex');
const BAD = Buffer.from(schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 31))));
const HOLDS = 'CREATE TABLE IF NOT EXISTS slash_holds (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL, bond TEXT NOT NULL, seen_ms INTEGER NOT NULL, census_key TEXT, rate INTEGER, hold_value INTEGER, hold_script BLOB, slash_height INTEGER)';

async function seat() {
  const s = await joinedWithLock({ servedFileGiven: { peers: () => [] } });
  const db = s.d.round.db;
  db.exec(HOLDS);
  const proof = (i, seenMs) => db.prepare('INSERT INTO served_file_proofs (proof_id, node_pubkey, bytes, signed_ms, slashable, seen_ms) VALUES (?, ?, ?, ?, 1, ?)')
    .run(Buffer.alloc(32, 0).fill(i & 0xff, 0, 1).fill((i >> 8) & 0xff, 1, 2), BAD, Buffer.from([1]), seenMs - 3600e3, seenMs);
  const hold = (proofHex, holdValue) => db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, hold_value) VALUES (?, 100, NULL, ?, ?, ?, ?, ?, ?)')
    .run(proofHex.split('').reverse().join(''), proofHex, hex(BAD), `${'11'.repeat(32)}:0`, Date.now() - 60000, '22'.repeat(32), holdValue);
  const payout = async (proofHex) => { const r = await fetch(`http://127.0.0.1:${s.d.port}/slash-payout?proof=${proofHex}`); return { status: r.status, body: await r.text() }; };
  return { s, proof, hold, payout };
}
const idOf = (i) => hex(Buffer.alloc(32, 0).fill(i & 0xff, 0, 1).fill((i >> 8) & 0xff, 1, 2));

test('5081-a: a slash stands by its proof id however many newer proofs this seat keeps', async () => {
  const h = await seat();
  try {
    const t0 = Date.now() - 86400e3;
    h.proof(1, t0);                                     // the slashed proof, the oldest
    for (let i = 2; i <= 502; i++) h.proof(i, t0 + i);  // 501 newer proofs
    h.hold(idOf(1), 50_000);
    const got = await h.payout(idOf(1));
    assert.equal(got.status, 200, `the slash of the oldest proof does not stand once 500 newer proofs are kept: ${got.status} ${got.body}`);
  } finally { await h.s.d.close(); }
});

test('5081-b: a hold whose value is not read yet does not stand with an escrow of 0 (no signed list paying nobody)', async () => {
  const h = await seat();
  try {
    h.proof(3, Date.now() - 3600e3);
    h.hold(idOf(3), null);
    const got = await h.payout(idOf(3));
    assert.equal(got.status, 404, `the seat signed a payout list over an unknown escrow (taken as 0): ${got.status} ${got.body}`);
    h.proof(4, Date.now() - 3600e3);
    h.hold(idOf(4), 50_000);
    assert.equal((await h.payout(idOf(4))).status, 200, 'a hold with its value stands');
  } finally { await h.s.d.close(); }
});
