// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4830 (audit wf20 f0-update-client #1): the key epoch a seat names (x-claim-key-epoch) is an UNSIGNED header, read so that seats on older and newer
// code can disagree (kanban #4450). One answer naming a made-up high epoch must not take away the page's early lock (kanban #606): once
// the round's threshold attests the one key, the page locks to it without waiting for the slowest seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId } from '../../arena-protocol/src/claim-key.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { attestedClaimKey } from '../src/join.js';

const RID = new Uint8Array(32).fill(0x45);
const seats = Array.from({ length: 7 }, () => { const sk = new Uint8Array(randomBytes(32)); return { sk, pk: schnorr.getPublicKey(sk) }; });
const curve = { verify: (s, m, k) => schnorr.verify(s, m, k) };
const KEY = Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(randomBytes(32)))]);

function signed(seat) {
  const a = { roundId: RID, claimPk: KEY, signerNodePubkey: seat.pk };
  const body = encodeClaimKeyAttestation(a);
  const sig = schnorr.sign(claimKeyAttestationId(a), seat.sk);
  const out = new Uint8Array(body.length + 64); out.set(body, 0); out.set(sig, body.length);
  return out;
}
const hang = (opts) => new Promise((_, reject) => { const s = opts && opts.signal; if (s) s.addEventListener('abort', () => reject(new Error('timed out')), { once: true }); });

async function run(attacker) {
  // seats 0..4: honest, epoch 0 (no header); seat 5: slow (answers only when the read times out); attacker: a copy of an honest
  // attestation (public: every seat serves it) under x-claim-key-epoch 65535
  const fetcher = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === 'evil') return new Response(signed(seats[attacker]), { headers: { 'x-claim-key-epoch': '65535' } });
    const i = Number(u.hostname.slice(1));
    if (i === 5) return hang(opts);
    await new Promise((r) => setTimeout(r, 50));   // honest seats answer within 50 ms; the attacker answers at once
    return new Response(signed(seats[i]));
  };
  const nodes = [...seats.map((_, i) => `http://s${i}`), 'http://evil'];
  const t0 = Date.now();
  const got = await attestedClaimKey({ round: { id: RID, settlementSlots: 7 }, signerNodes: seats.map((s) => s.pk), nodes, curve, fetcher, timeoutMs: 6000 });
  return { got, ms: Date.now() - t0 };
}

test('one answer naming a made-up key epoch does not hold the lock until the slowest seat times out', async () => {
  const { got, ms } = await run(6);
  assert.equal(got.ok, true, got.why);
  assert.equal(toHex(got.claimPk), toHex(KEY));
  assert.equal(got.keyEpoch, 0);
  assert.ok(ms < 2000, `the page waited ${ms} ms for a slow seat although 5 of 7 had attested the key at once (one forged epoch header)`);
});
