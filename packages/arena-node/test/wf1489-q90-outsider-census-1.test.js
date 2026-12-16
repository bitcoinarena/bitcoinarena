// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 outsider-census 1 (P5, fix of #3254 does not hold): POST /seating is public. A stranger reads a round's standing
// certificate off GET /seating (or /seating-batch) and posts it back with the LAST seated member's signature replaced by 64 fresh
// random bytes, a different junk each time. The canonical form now differs from the held bytes (the junk is a seated member's slot,
// not an extra pair) and its sha256 is new, so neither the canonical shortcut nor the refusedCerts cache of #3254 answers it:
// keepCert draws the round and verifySeating checks all 7 seated signatures (6 good, the 7th junk) on every request.
// SAFE: a certificate for the very seating already held (same round, role and seated list) is answered from the held certificate,
// whose signatures were checked when it was kept: no signature check per stranger request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate, decodeSeatingCertificate, seatedFrom } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const START = 60500n;

const setup = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START };
  const bytes = encodeRoundContract(c); const rid = roundIdOf(c);
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const round = { db, pubkey: nodes[0].pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
  let draws = 0;
  const drawn = nodes.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: 'http://x' } }));
  const roster = { committeeFor: () => { draws++; return { ok: true, drawn }; } };
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const agent = seatingAgent({ round, roster, sign: (m) => schnorr.sign(m, nodes[0].secret), verify, fetcher: async () => new Response('', { status: 404 }), nowMs: () => Number(START) - 150000 });
  const seated = seatedFrom({ drawn: nodes.map((n) => n.pubkey), present: nodes.map((n) => n.pubkey), slots: 7 });
  const signatures = seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role: 'game', seated }, (m) => schnorr.sign(m, nodes.find((n) => toHex(n.pubkey) === toHex(k)).secret)) }));
  const cert = encodeSeatingCertificate({ roundId: rid, role: 'game', seated, signatures });
  assert.deepEqual(agent.keepCert(rid, 'game', cert), { ok: true, kept: true });
  return { agent, rid, cert, seated, signatures, verifies: () => verifies, draws: () => draws };
};


test('wf1489 q90 outsider-census 1: re-posting the held seating with one junk seated signature costs no signature check', () => {
  const { agent, rid, seated, signatures, ...w } = setup();
  const v0 = w.verifies(), d0 = w.draws();
  const N = 50;
  for (let i = 0; i < N; i++) {
    const junk = new Uint8Array(64); for (let j = 0; j < 64; j++) junk[j] = (i * 31 + j * 7 + 1) & 0xff;
    const last = seated[seated.length - 1];
    const sigs = signatures.map((x) => (toHex(x.nodePubkey) === toHex(last) ? { nodePubkey: x.nodePubkey, signature: junk } : x));
    const body = encodeSeatingCertificate({ roundId: rid, role: 'game', seated, signatures: sigs });
    // what server.js POST /seating does with the body
    const d = decodeSeatingCertificate(body);
    agent.keepCert(d.roundId, d.role, encodeSeatingCertificate(d));
  }
  const verifies = w.verifies() - v0, draws = w.draws() - d0;
  console.log(`  ${N} stranger POST /seating of the held seating with a fresh junk last signature: ${verifies} BIP-340 checks, ${draws} draws`);
  assert.equal(verifies, 0, `${verifies} signature checks (${verifies / N} per request) for the seating already held`);
});
