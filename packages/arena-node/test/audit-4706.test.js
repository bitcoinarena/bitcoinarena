// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4706 (wf20 c1 outsider/census 2, P5, gap in #2699): POST /stall-notes (server.js) reads up to 4,096 hex lines of an open, unsigned body
// (8 MiB default body cap) and hands each to stall.take, which runs verifyStallNote - a full BIP-340 verify - BEFORE its cheap check
// that this seat holds the round. No early stop after bad signatures as #2699 gave POST /presents. A stranger with no bond posts 4,096
// StallNotes under any valid curve key, random signatures, invented rounds: 4,096 verifies on the seat's one thread per request.
// SAFE: a body of junk StallNotes for rounds this seat does not hold costs at most a handful of signature checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { stallBook } from '../src/stall-book.js';
import { signStallNote, STALL_STAGE } from '../../arena-protocol/src/stall.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('POST /stall-notes: 4,096 junk StallNotes for invented rounds cost at most 8 signature checks', () => {
  const db = new DatabaseSync(':memory:');
  const round = { db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: () => null, now: () => Date.now() };
  let verifies = 0;
  const verify = (s, m, k) => { verifies++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const stall = stallBook({ round, presence: { drawOf: () => null }, verify, sign: () => new Uint8Array(64) });
  const attacker = schnorr.getPublicKey(new Uint8Array(32).fill(7));
  const other = schnorr.getPublicKey(new Uint8Array(32).fill(9));
  const lines = [];
  for (let i = 0; i < 4096; i++) lines.push(toHex(signStallNote({ roundId: randomBytes(32), stage: STALL_STAGE.RESULT, silent: [other] }, attacker, () => randomBytes(64))));
  const body = lines.join('\n');
  // the door, as server.js runs it (POST /stall-notes)
  const t0 = performance.now();
  const got = body.split(/\s+/).filter(Boolean).slice(0, 4096);
  let took = 0; for (const h of got) { try { if (stall.take(fromHex(h)).ok) took++; } catch { /* not one */ } }
  const ms = performance.now() - t0;
  console.log(`one POST /stall-notes of ${got.length} junk notes (${body.length} bytes): ${verifies} BIP-340 verifies, ${ms.toFixed(0)} ms of the seat thread, took ${took}`);
  assert.equal(took, 0);
  assert.ok(verifies <= 8, `a stranger's junk body cost ${verifies} signature checks (${ms.toFixed(0)} ms) - none of its rounds is held here`);
});
