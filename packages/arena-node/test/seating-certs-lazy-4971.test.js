// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4971: the seating agent read and decoded every seat_certs row when it was made - one per round and role ever seated here, twice (the
// certificates map and the table reseat lists), on the start path, with no bound. A certificate is now read when it is asked for, and the reseat
// lists are filled from seat_reseats and a paged pass that decodes a certificate only for a later round of a table.
// Run with --experimental-test-module-mocks (npm test passes it).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as real from '../../arena-protocol/src/seating.js';

const counts = { decoded: 0 };
mock.module('../../arena-protocol/src/seating.js', { namedExports: { ...real, decodeSeatingCertificate: (b) => { counts.decoded += 1; return real.decodeSeatingCertificate(b); } } });
const { DatabaseSync } = await import('node:sqlite');
const { schnorr } = await import('@noble/curves/secp256k1.js');
const { seatingAgent } = await import('../src/seating-agent.js');
const { encodeRoundContract, roundId: roundIdOf } = await import('../../arena-protocol/src/contracts.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const { contractFor } = await import('./window-fixture.js');

const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const N = 3000;

function store() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const c = { ...contractFor(nodes.map((n) => n.pubkey)), startTimeMs: 600500n, protocolVersion: 2 };
  const bytes = encodeRoundContract(c), rid = roundIdOf(c);
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const keys = nodes.map((n) => n.pubkey);
  const cert = real.encodeSeatingCertificate({ roundId: rid, role: 'game', seated: keys, signatures: keys.map((k, i) => ({ nodePubkey: k, signature: real.signSeating({ roundId: rid, role: 'game', seated: keys }, (m) => schnorr.sign(m, nodes[i].secret)) })) });
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
  const make = ({ onSeated, signerNodes } = {}) => seatingAgent({ round: signerNodes ? { ...round, signerNodes } : round, roster: { committeeFor: () => ({ ok: true, drawn: [] }) },
    sign: () => new Uint8Array(64), verify: () => true, fetcher: async () => new Response('{}'), ...(onSeated ? { onSeated } : {}) });
  make();   // the schema
  const put = db.prepare('INSERT INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)');
  put.run(rid, 'game', cert);
  for (let i = 1; i < N; i++) put.run(Buffer.alloc(32, 0).fill(i & 0xff, 0, 1).fill((i >> 8) & 0xff, 1, 2), 'game', cert);   // rounds this seat no longer holds
  return { db, rid, make, keys };
}

test(`#4971 an agent made on a store of ${N} certificates decodes none of them; one asked for is read then`, () => {
  const s = store();
  counts.decoded = 0;
  const agent = s.make();
  assert.equal(counts.decoded, 0, 'no certificate decoded when the agent is made');
  assert.deepEqual(agent.seatedFor(s.rid, 'game'), s.keys.map(toHex), 'the certificate held still seats its round');
  assert.ok(counts.decoded <= 2, `asked for, it is read: ${counts.decoded} decode(s)`);
});

test('#4971 the reseat lists are read from seat_reseats with one decode per check-in certificate', () => {
  const s = store();
  const put = s.db.prepare('INSERT INTO seat_reseats (round_id, role, anchor, idx) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= 50; i++) put.run(Buffer.alloc(32, 0).fill(i & 0xff, 0, 1), 'game', 'aa'.repeat(32), i);
  counts.decoded = 0;
  s.make();
  assert.equal(counts.decoded, 50, 'each check-in certificate decoded once, the other certificates not at all');
});

// THE FIRST TICK'S WRITE-IN AGAIN (kanban #1940) READS seat_certs A PAGE A TURN AND DECODES ONLY A HELD ROUND'S CERTIFICATE: it read every settlement
// row in one statement and decoded each before it asked whether the round is still held (3000 rows, 3000 decodes after the first tick)
test(`#4971 the first tick decodes no settlement certificate of the ${N - 1} rounds gone, and still writes in the held round's seated`, async () => {
  const s = store();
  const cert = real.encodeSeatingCertificate({ roundId: s.rid, role: 'settlement', seated: s.keys,
    signatures: s.keys.map((k, i) => ({ nodePubkey: k, signature: real.signSeating({ roundId: s.rid, role: 'settlement', seated: s.keys }, (m) => schnorr.sign(m, nodes[i].secret)) })) });
  const put = s.db.prepare('INSERT INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)');
  for (let i = 1; i < N; i++) put.run(Buffer.alloc(32, 0).fill(i & 0xff, 0, 1).fill((i >> 8) & 0xff, 1, 2), 'settlement', cert);   // rounds gone from this seat
  put.run(s.rid, 'settlement', cert);                     // the held round, kept last: its signer nodes are not its seated yet
  const applied = [];
  const agent = s.make({ onSeated: (rid, role, seated) => applied.push({ rid: toHex(rid), role, seated: seated.map(toHex) }), signerNodes: () => [] });
  counts.decoded = 0;
  await agent.tick();
  assert.deepEqual({ decodedAtMost2: counts.decoded <= 2, applied }, { decodedAtMost2: true, applied: [{ rid: toHex(s.rid), role: 'settlement', seated: s.keys.map(toHex) }] },
    `${counts.decoded} certificate(s) decoded at the first tick`);
});
