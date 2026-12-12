// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4686 (wf20 c1 outsider/census 1) (P5, gap in #2699): POST /presence (server.js) reads up to 4,096 hex lines of an open, unsigned body and
// hands each to presence.takeProof, which runs verifyPresent - a full BIP-340 verify - BEFORE its cheap check that this seat holds the
// round at all. #2699 stopped the same junk on POST /presents after BAD_VERIFIES_PER_BATCH (8) bad signatures; POST /presence has no
// such stop and no round check first. A stranger with no bond sends 4,096 PRESENTs under any valid curve key with random signatures for
// invented round ids: 4,096 verifies on the seat's one thread per request (and each flushes the shared 16,384-answer verify cache).
// SAFE: a body of junk PRESENTs for rounds this seat does not hold costs at most a handful of signature checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presenceBook } from '../src/presence-book.js';
import { signPresent } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('POST /presence: 4,096 junk PRESENTs for invented rounds cost at most 8 signature checks', () => {
  const db = new DatabaseSync(':memory:');
  const round = { db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: () => null, now: () => Date.now() };
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const presence = presenceBook({ round, roster: {}, verify });
  const attacker = schnorr.getPublicKey(new Uint8Array(32).fill(7));
  // the body the stranger posts: one hex PRESENT a line, random signature, invented round
  const lines = [];
  for (let i = 0; i < 4096; i++) lines.push(toHex(signPresent({ roundId: randomBytes(32), role: 'game', nodePubkey: attacker }, () => randomBytes(64))));
  const body = lines.join('\n');
  // the door, as server.js runs it (POST /presence)
  const t0 = performance.now();
  const got = body.split(/\s+/).filter(Boolean).slice(0, 4096);
  let took = 0; for (const h of got) { try { if (presence.takeProof(fromHex(h), null).ok) took++; } catch { /* not one */ } }
  const ms = performance.now() - t0;
  console.log(`one POST /presence of ${got.length} junk PRESENTs: ${verifies} BIP-340 verifies, ${ms.toFixed(0)} ms of the seat thread, took ${took}`);
  assert.equal(took, 0);
  assert.ok(verifies <= 8, `a stranger's junk body cost ${verifies} signature checks (${ms.toFixed(0)} ms) - none of its rounds is held here`);
});

test('takeProof on a held round: a bad signature is refused as refusedVerify, so the POST /presence door can stop early', () => {
  const db = new DatabaseSync(':memory:');
  const round = { db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: () => null, now: () => Date.now() };
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const presence = presenceBook({ round, roster: {}, verify, closeOfRound: () => 1000n });
  const sk = new Uint8Array(32).fill(7); const node = schnorr.getPublicKey(sk);
  const rid = randomBytes(32);
  const junk = presence.takeProof(signPresent({ roundId: rid, role: 'game', nodePubkey: node }, () => randomBytes(64)), null);
  assert.equal(junk.ok, false); assert.equal(junk.refusedVerify, true); assert.equal(verifies, 1);
  const good = presence.takeProof(signPresent({ roundId: rid, role: 'game', nodePubkey: node }, (m) => schnorr.sign(m, sk)), null);
  assert.equal(good.ok, true);
});
