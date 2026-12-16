// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT gossip a9 r2-1 (gap in #2806): GET /served re-verifies every FINAL the seat holds in the window on every request whose
// (from, to) differs. The #2912 DOOR_SLOW_CACHE answers only the SAME query again; a stranger who moves `to` by one millisecond per
// request misses it each time, so each anonymous GET costs one BIP-340 verify per held FINAL on the seat's thread.
// SAFE: a FINAL this seat verified (at intake, or for the previous request) is not verified again for a shifted window - the
// second request costs a small fraction of the first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { b32, opts } from './window-fixture.js';

const SECRETS = [b32(0x41), b32(0x42), b32(0x43)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const ROUNDS = 1200;

test('a stranger shifting GET /served?to= by 1 ms does not make the seat re-verify every held FINAL again', async () => {
  const store = openStore(':memory:');
  const now = Date.now();
  const ins = store.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)');
  const sn = store.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  for (let i = 0; i < ROUNDS; i++) {
    const rid = new Uint8Array(32); rid[0] = 0x5a; rid[1] = i >> 8; rid[2] = i & 0xff;
    const at = now - 3600000 - i * 1000;
    for (const k of SEATS) sn.run(rid, k);
    for (const s of SECRETS) {
      const bytes = signFinalSig({ roundId: rid, entryId: b32(1), runId: b32(0x77), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(at) }, (d) => schnorr.sign(d, s));
      ins.run(rid, bytes.subarray(35, 67), b32(0x77), bytes.subarray(99, 131), bytes, at);
    }
  }
  const d = await serve(store, { port: 0, ...opts });
  try {
    const time = async (to) => { const t0 = performance.now(); const r = await fetch(`http://127.0.0.1:${d.port}/served?to=${to}&from=${now - 86400000}`); const j = await r.json(); return { ms: performance.now() - t0, j }; };
    const first = await time(now);
    assert.equal(first.j.rounds, ROUNDS, 'every held round is listed');
    const again = await time(now);   // the same query: the door cache answers
    const shifted = [];
    for (let i = 1; i <= 3; i++) shifted.push(await time(now + i));
    const worst = Math.max(...shifted.map((x) => x.ms));
    console.log(`  /served first ${first.ms.toFixed(0)} ms, same query ${again.ms.toFixed(0)} ms, to+1..3: ${shifted.map((x) => x.ms.toFixed(0)).join(' ')} ms (${ROUNDS * SEATS.length} FINALs)`);
    assert.ok(worst < Math.max(100, first.ms * 0.25),
      `a stranger's GET /served with to shifted by 1 ms held the seat ${worst.toFixed(0)} ms (the first read ${first.ms.toFixed(0)} ms): every held FINAL verified again`);
  } finally { await d.close(); }
});
