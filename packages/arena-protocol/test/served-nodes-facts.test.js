// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4020: servedFinalFacts + servedNodesOfFacts answer what servedNodes answers for rounds with no `sources` (a reader's own rounds),
// for any window over the facts read once - GET /served reads a rounded window's facts once and answers every window inside it from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify as edVerify, createPublicKey } from 'node:crypto';
import { servedNodes, servedFinalFacts, servedNodesOfFacts } from '../src/served-nodes.js';
import { signFinalSig } from '../src/final-sig.js';

const edKey = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const verify = (sig, digest, key) => edVerify(null, Buffer.from(digest), createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const b32 = (n) => new Uint8Array(32).fill(n);
const NODES = Array.from({ length: 5 }, edKey);
const T = 1792090683000n;
const final = (node, roundId, entry, atMs) => signFinalSig({ roundId, entryId: b32(entry), runId: b32(0x77), signerPubkey: node.pub, signedAtMs: atMs },
  (d) => new Uint8Array(sign(null, Buffer.from(d), node.key)));

test('servedNodesOfFacts over facts read once is servedNodes, for every window and every kind of FINAL', () => {
  const r = (n, committee) => ({ roundId: b32(n), committee: committee.map((x) => x.pub), finals: [] });
  const r1 = r(1, NODES.slice(0, 3)), r2 = r(2, NODES.slice(1, 4)), r3 = r(3, NODES.slice(2, 5)), r4 = r(4, NODES.slice(0, 2));
  for (const [i, n] of NODES.slice(0, 3).entries()) r1.finals.push(final(n, r1.roundId, 0xa1, T - 1000n + BigInt(i)), final(n, r1.roundId, 0xa2, T + 1000n));   // a node twice
  for (const n of NODES.slice(1, 4)) r2.finals.push(final(n, r2.roundId, 0xb1, T));
  const forged = final(NODES[2], r3.roundId, 0xc1, T + 5n); forged[forged.length - 1] ^= 1;
  r3.finals.push(forged, final(NODES[2], r3.roundId, 0xc2, T + 6n), final(NODES[3], r3.roundId, 0xc1, T + 7n));   // forged first, then a good one of the same node
  r3.finals.push(final(NODES[0], r3.roundId, 0xc1, T), final(NODES[3], r1.roundId, 0xc3, T), Uint8Array.of(1, 2, 3));   // not of the committee, another round, junk
  r4.finals.push(final(NODES[0], r4.roundId, 0xd1, T - 1n));
  const rounds = [r1, r2, r3, r4, { roundId: b32(9) }, null];
  const facts = servedFinalFacts({ rounds, verify });
  for (const [from, to] of [[T - 86400000n, T + 86400000n], [T - 1000n, T + 1n], [T, T + 1n], [T + 1n, T + 6n], [T + 6n, T + 8n], [T - 999n, T], [T + 1000n, T + 1001n]]) {
    assert.deepEqual(servedNodesOfFacts({ rounds: facts, fromMs: from, toMs: to }), servedNodes({ rounds, fromMs: from, toMs: to, verify }), `window [${from - T}, ${to - T})`);
  }
  // a round's FINALs cut to part of them, in their order: servedNodes over the same part
  const part = facts.map((x) => ({ ...x, finals: x.finals.filter((_, j) => j % 2 === 0) }));
  const partRounds = rounds.map((x) => (x && x.finals ? { ...x, finals: x.finals.filter((_, j) => j % 2 === 0) } : x));
  assert.deepEqual(servedNodesOfFacts({ rounds: part, fromMs: T - 2000n, toMs: T + 2000n }), servedNodes({ rounds: partRounds, fromMs: T - 2000n, toMs: T + 2000n, verify }));
});

test('servedFinalFacts checks each FINAL once and keeps what it was handed beside its bytes', () => {
  let checks = 0;
  const counted = (...a) => { checks++; return verify(...a); };
  const r1 = { roundId: b32(1), committee: NODES.slice(0, 3).map((n) => n.pub), finals: NODES.slice(0, 3).map((n) => ({ bytes: final(n, b32(1), 0xa1, T), seenMs: 7 })) };
  const facts = servedFinalFacts({ rounds: [r1], verify: counted });
  assert.equal(checks, 3);
  assert.equal(facts[0].finals[0].final.seenMs, 7);
  for (let i = 0; i < 5; i++) servedNodesOfFacts({ rounds: facts, fromMs: T - BigInt(i), toMs: T + 1n + BigInt(i) });
  assert.equal(checks, 3, 'reading windows over the facts checks nothing again');
  assert.equal(servedNodesOfFacts({ rounds: facts, fromMs: T, toMs: T + 1n }).rounds, 1);
});
