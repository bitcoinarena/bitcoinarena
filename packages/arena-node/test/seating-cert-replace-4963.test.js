// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4963, #5101: a held seating certificate is replaced in one transaction. The #4891 rule-4 branch (two certificates, the lower list hash
// stands) wrote seat_equivocations, seat_lower_stands, seat_certs and the reseat row one autocommit at a time: a throw (or a crash) after the
// first ones kept the flag "the lower list hash stands" with the higher certificate still held - after a restart this seat seated the other
// list than every other seat. Here the seat_certs UPDATE throws (a trigger), and no row of the replace may stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate, seatingId } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const ROLE = 'game';
const START = 600500n, CLOSE = Number(START - 120000n);
const hx = (idx) => idx.map((i) => toHex(nodes[i].pubkey));
const A = [0, 1, 2, 3, 4, 5, 8], B = [0, 1, 2, 3, 4, 6, 7];

function seat(db) {
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START, entryCloseMs: START + 600000n, protocolVersion: 2 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c);
  db.exec('CREATE TABLE IF NOT EXISTS rounds (round_id BLOB, contract BLOB)');
  if (!db.prepare('SELECT 1 FROM rounds WHERE round_id = ?').get(rid)) db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } }));
  const fetcher = async () => new Response(JSON.stringify({ rounds: {} }), { status: 200 });
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
  const seated = [];
  const agent = seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn }) }, sign: signer(nodes[0]), fetcher, nowMs: () => CLOSE + 1000,
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, onSeated: (r, role, list) => seated.push(list.map(toHex)) });
  const certFor = (idx) => { const keys = idx.map((k) => nodes[k].pubkey);
    return encodeSeatingCertificate({ roundId: rid, role: ROLE, seated: keys, signatures: idx.map((k) => ({ nodePubkey: nodes[k].pubkey, signature: signSeating({ roundId: rid, role: ROLE, seated: keys }, signer(nodes[k])) })) }); };
  const idOf = (idx) => toHex(seatingId({ roundId: rid, role: ROLE, seated: idx.map((k) => nodes[k].pubkey) }));
  return { agent, rid, certFor, idOf, seated };
}
const rows = (db, rid) => Object.fromEntries(['seat_equivocations', 'seat_lower_stands'].map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE round_id = ?`).get(rid).n]));

test('#4963 a throw between the certificate writes of the lower-list-hash replace keeps none of them', async () => {
  const db = new DatabaseSync(':memory:');
  const s = seat(db);
  const [lower, higher] = s.idOf(A) < s.idOf(B) ? [A, B] : [B, A];
  assert.equal(s.agent.keepCert(s.rid, ROLE, s.certFor(higher)).kept, true, 'the higher list is held first');
  s.seated.length = 0;
  db.exec("CREATE TRIGGER fail_cert BEFORE UPDATE ON seat_certs BEGIN SELECT RAISE(ABORT, 'the disk is gone'); END");
  assert.throws(() => s.agent.keepCert(s.rid, ROLE, s.certFor(lower)), /the disk is gone/);
  assert.deepEqual(rows(db, s.rid), { seat_equivocations: 0, seat_lower_stands: 0 }, 'no write of the failed replace is kept');
  assert.deepEqual(s.agent.seatedFor(s.rid, ROLE), hx(higher), 'the certificate held still seats the round, here and in the store');
  assert.deepEqual(s.seated, [], 'onSeated is not called for a replace that did not commit');
  // the next copy, the disk back, replaces it whole
  db.exec('DROP TRIGGER fail_cert');
  const r = s.agent.keepCert(s.rid, ROLE, s.certFor(lower));
  assert.equal(r.equivocation, true);
  assert.deepEqual(rows(db, s.rid), { seat_equivocations: 1, seat_lower_stands: 1 });
  assert.deepEqual(s.agent.seatedFor(s.rid, ROLE), hx(lower), 'the lower list hash stands');
  assert.deepEqual(s.seated, [hx(lower)], 'onSeated once, after the commit');
  // and a restart reads the same seating back
  assert.deepEqual(seat(db).agent.seatedFor(s.rid, ROLE), hx(lower), 'after a restart too');
});
