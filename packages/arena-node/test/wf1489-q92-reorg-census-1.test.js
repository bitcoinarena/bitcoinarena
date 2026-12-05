// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 reorg-census-1: a seating certificate kept under a beacon that a reorg (deeper than census_confirmations - testnet4
// reorganises 11-14 deep, #727/#4147) took away stays the round's seating for good. The draw on the new beacon seats other nodes; the
// honest certificate of the new draw is refused ("the first seating does not stand") and seatedFor keeps naming the orphaned draw's
// seated - nodes the chain's draw did not pick. SAFE: a held certificate that does not stand against the current draw is not the
// round's seating, and the certificate of the current draw is taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seatingAgent } from '../src/seating-agent.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { signSeating, encodeSeatingCertificate, seatedFrom } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 13 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const signer = (n) => (m) => schnorr.sign(m, n.secret);
const START = 60500n;
const NOW = Number(START) - 150000;

const certOf = (rid, role, drawnNodes) => {
  const seated = seatedFrom({ drawn: drawnNodes.map((n) => n.pubkey), present: drawnNodes.map((n) => n.pubkey), slots: 7 });
  return { seated: seated.map(toHex), bytes: encodeSeatingCertificate({ roundId: rid, role, seated,
    signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role, seated }, signer(nodes.find((n) => toHex(n.pubkey) === toHex(k)))) })) }) };
};

test('a seating kept under a beacon a reorg replaced does not stay the round\'s seating against the new draw', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const c = { ...contractFor(nodes.slice(0, 7).map((n) => n.pubkey)), startTimeMs: START };
  const bytes = encodeRoundContract(c);
  const rid = roundIdOf(c);
  db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(rid, bytes);
  const me = nodes[0];
  const round = { db, pubkey: me.pubkey, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null) };
  // the draw on the beacon block B1 (old branch), then on B1' after a reorg past the beacon's depth
  const drawA = nodes.slice(0, 9);
  const drawB = [...nodes.slice(4, 9), ...nodes.slice(9, 13)];
  let drawn = drawA;
  const roster = { committeeFor: () => ({ ok: true, drawn: drawn.map((n) => ({ pubkey: n.pubkey, advert: { endpoint: n.endpoint } })) }) };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const fetcher = async () => new Response('{"rounds":{}}', { status: 200 });
  const agent = seatingAgent({ round, roster, sign: signer(me), verify, fetcher, nowMs: () => NOW });

  const old = certOf(rid, 'game', drawA);
  assert.equal(agent.keepCert(rid, 'game', old.bytes).ok, true, 'the seating of the old branch\'s draw is kept');

  // the reorg: the chain's beacon is another block, the draw is another
  drawn = drawB;
  const now = certOf(rid, 'game', drawB);
  const r = agent.keepCert(rid, 'game', now.bytes);
  const seated = agent.seatedFor(rid, 'game');
  const inDraw = new Set(drawB.map((n) => toHex(n.pubkey)));
  console.log('new draw cert:', JSON.stringify(r), '| seatedFor:', seated && seated.map((k) => k.slice(0, 8)).join(','),
    '| of them in the chain\'s draw:', seated ? seated.filter((k) => inDraw.has(k)).length : 0);
  assert.ok(seated && seated.every((k) => inDraw.has(k)),
    'the round\'s seating names only nodes the chain\'s current draw drew');
  assert.deepEqual(seated, now.seated, 'and it is the certificate of the current draw');
});
