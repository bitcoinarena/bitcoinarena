// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r110 (find-only): handoffSignedResult reads each committee endpoint's whole GET /results body (no byte cap) and runs one
// BIP-340 verify per record that names a committee key - no bound on records per endpoint. ONE seat answers 20 000 records under its own
// (or any member's) key with junk signatures: the login page's way back (and the hosted Orange Pill Run client) verifies all of them on the
// main thread, every time the result is read (the OPR client re-reads every 5 s for 15 min).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { handoffSignedResult } from '../src/handoff.js';
import { encodePlayerResult, joinSignedResult, OUTCOMES } from '../../arena-protocol/src/result.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const bytes = (n, b) => new Uint8Array(32).fill(b + n);

test('wf1489 r110-3: one seat\'s /results answer cannot make the page verify an unbounded number of records', async () => {
  const roundId = bytes(0, 0x10);
  const keys = Array.from({ length: 7 }, (_, i) => schnorr.getPublicKey(bytes(i, 0x40)));
  const committee = keys.map((k, i) => ({ node: toHex(k), endpoint: `https://n${i}.example` }));
  const N = 20000;
  const one = (i) => joinSignedResult(encodePlayerResult({ roundId, playerPubkey: bytes(0, 0x90), outcome: OUTCOMES[0], score: i, transcriptHash: bytes(1, 0x70), simCoreHash: bytes(2, 0x70), nodePubkey: keys[6] }), new Uint8Array(64).fill(1));
  const rec = one(0), body = new Uint8Array(rec.length * N);
  for (let i = 0; i < N; i++) body.set(one(i), i * rec.length);
  const fetcher = async (url) => {
    if (!url.includes('n6.example')) return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, arrayBuffer: async () => body.buffer.slice(0) };
  };
  let verifies = 0;
  const verify = () => { verifies++; return false; };
  const t0 = Date.now();
  await handoffSignedResult({ roundId: toHex(roundId), entryId: toHex(bytes(3, 0xa0)), committee, verify, fetcher });
  console.log(`body ${body.length} bytes from one seat: ${verifies} signature checks, ${Date.now() - t0} ms (with a no-op verify)`);
  // SAFE: a bounded number of checks per endpoint (one record per committee key is all an honest seat answers for one entry)
  assert.ok(verifies <= 7 * 4, `one seat made the page run ${verifies} signature checks for one result read`);
});
