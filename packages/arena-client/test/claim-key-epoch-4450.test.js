// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE LOCKS ONLY TO THE HIGHEST-EPOCH CLAIM KEY THE ROUND'S THRESHOLD ATTESTS (kanban #4450, spec ruling #4450 comment 13470 (3)).
//
// A committee's key may be made again under a later key epoch when a holder is gone for good (#4449). Each seat names the epoch of the key
// it attests (x-claim-key-epoch); a seat on older code names none (epoch 0). Attestations are counted per (key, epoch); the highest epoch
// with threshold wins; two keys of one epoch both attested are refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId } from '../../arena-protocol/src/claim-key.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { attestedClaimKey, keyEpochOfAnswer } from '../src/join.js';

const RID = new Uint8Array(32).fill(0x44);
const point = () => { const s = randomBytes(32); return schnorr.getPublicKey(s) && Uint8Array.from([0x02, ...schnorr.getPublicKey(s)]); };
const seats = Array.from({ length: 7 }, () => { const sk = new Uint8Array(randomBytes(32)); return { sk, pk: schnorr.getPublicKey(sk) }; });
const curve = { verify: (s, m, k) => schnorr.verify(s, m, k) };

function signed(seat, claimPk) {
  const a = { roundId: RID, claimPk, signerNodePubkey: seat.pk };
  const body = encodeClaimKeyAttestation(a);
  const sig = schnorr.sign(claimKeyAttestationId(a), seat.sk);
  const out = new Uint8Array(body.length + 64); out.set(body, 0); out.set(sig, body.length);
  return out;
}

/** answers[i]: { key, epoch } (epoch undefined: a seat on older code, no header) or null (down). */
function page(answers) {
  const fetcher = async (url) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1));
    if (u.pathname !== '/claim-key') return new Response('no', { status: 404 });
    const a = answers[i];
    if (!a) return new Response('down', { status: 500 });
    return new Response(signed(seats[i], a.key), { headers: a.epoch === undefined ? {} : { 'x-claim-key-epoch': String(a.epoch) } });
  };
  return attestedClaimKey({ round: { id: RID, settlementSlots: 7 }, signerNodes: seats.map((s) => s.pk), nodes: seats.map((_, i) => `http://s${i}`),
    curve, fetcher, timeoutMs: 5000 });
}

test('#4449 after the re-key: five seats attest epoch 1, the returned holder attests epoch 0 - the page locks to epoch 1', async () => {
  const k0 = point(), k1 = point();
  const got = await page([{ key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k0, epoch: 0 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, null]);
  assert.equal(got.ok, true, got.why);
  assert.equal(toHex(got.claimPk), toHex(k1));
  assert.equal(got.keyEpoch, 1);
  assert.equal(got.attested, 5);
});

test('during a seat-by-seat roll: seats on older code (no header) attest epoch 0, too few for a threshold beside the new epoch - the page locks to epoch 1; with epoch 1 not formed it locks to epoch 0 as before', async () => {
  const k0 = point(), k1 = point();
  const mixed = await page([{ key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k0 }, { key: k0 }]);
  assert.equal(mixed.ok, true, mixed.why);
  assert.equal(toHex(mixed.claimPk), toHex(k1));
  const old = await page([{ key: k0 }, { key: k0 }, { key: k0, epoch: 0 }, { key: k0 }, { key: k0, epoch: 0 }, null, null]);
  assert.equal(old.ok, true, old.why);
  assert.equal(toHex(old.claimPk), toHex(k0));
  assert.equal(old.keyEpoch, 0);
});

test('the live #4449 state before the re-key: 4 of 5 attest epoch 0 - refused, nothing is locked', async () => {
  const k0 = point();
  const got = await page([{ key: k0 }, { key: k0 }, { key: k0 }, { key: k0 }, null, null, null]);
  assert.equal(got.ok, false);
  assert.equal(got.attested, 4);
});

test('a seat naming a wrong epoch for the key is counted under that epoch alone: it cannot lift or split a key', async () => {
  const k1 = point();
  const got = await page([{ key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 1 }, { key: k1, epoch: 9 }, null]);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.keyEpoch, 1);
  assert.equal(got.attested, 5);
  assert.equal(keyEpochOfAnswer({ headers: new Headers({ 'x-claim-key-epoch': 'x' }) }), 0);
  assert.equal(keyEpochOfAnswer({ headers: new Headers({}) }), 0);
  assert.equal(keyEpochOfAnswer({ headers: new Headers({ 'x-claim-key-epoch': '3' }) }), 3);
});
