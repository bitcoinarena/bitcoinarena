// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A dealer proves that it knows the secret of its deal's ephemeral key, beside the deal (#6273, ruling 22072).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { feldmanGroup as curve } from '../src/curve.js';
import { encodeBundle, decodeBundle } from '../src/dkg-attempts.js';
import { dealContribution, contributionId, dealerIsProven, proveDealer, encodeContribution, epochId } from '../../arena-protocol/src/dkg.js';
import { FIELD } from '../../arena-protocol/src/shares.js';

const h = (s) => new Uint8Array(createHash('sha256').update(s).digest());
const keys = [1, 2, 3].map((i) => curve.pointX(h(`member ${i}`)));
const id = epochId(keys);
const dealt = async (n, from = keys[0]) => {
  const ephemeralSecret = h(`ephemeral ${n}`);
  const d = await dealContribution({ secret: h(`secret ${n}`), signerNodes: keys, epochId: id, from, ephemeralSecret, ephemeralPubkey: curve.pointX(ephemeralSecret),
    coefficients: [7n], needed: 2, curve });
  assert.ok(d.ok, d.why);
  return { ...d, ephemeralSecret };
};
const holds = (c, proof, over = {}) => dealerIsProven({ scopeId: c.epochId, from: c.from, ephemeralPubkey: c.ephemeralPubkey, dealId: contributionId(c), proof, curve, ...over });

test('a deal\'s proof holds for even and odd ephemeral keys, and for that deal, dealer, key and scope only', async () => {
  const parity = new Set();
  for (let n = 0; n < 12; n++) {
    const { contribution: c, dealProof, ephemeralSecret } = await dealt(n);
    parity.add(curve.pointFromScalar(BigInt(`0x${Buffer.from(ephemeralSecret).toString('hex')}`) % FIELD)[0]);
    assert.equal(holds(c, dealProof), true);
  }
  assert.deepEqual([...parity].sort(), [2, 3], 'both parities were run');
  const { contribution: c, dealProof } = await dealt(1), other = await dealt(2);
  assert.equal(holds(c, other.dealProof), false);
  assert.equal(holds(c, dealProof, { from: keys[1] }), false);
  assert.equal(holds(c, dealProof, { scopeId: h('another scope') }), false);
  assert.equal(holds(c, dealProof, { dealId: h('another deal') }), false);
  assert.equal(holds(c, dealProof, { ephemeralPubkey: other.contribution.ephemeralPubkey }), false);
  for (const bad of [null, new Uint8Array(64), new Uint8Array(64).fill(255), dealProof.subarray(1)]) assert.equal(holds(c, bad), false);
  assert.throws(() => proveDealer({ scopeId: id, from: keys[0], ephemeralPubkey: other.contribution.ephemeralPubkey, dealId: h('x'), ephemeralSecret: h('ephemeral 1'), curve }));
});

test('a bundle carries the proof beside the signature, and one without proofs is byte for byte as before', async () => {
  const { contribution: c, dealProof } = await dealt(1);
  const parts = { from: keys[0], messages: [], dealings: [encodeContribution(c)], dealSigs: ['ab'.repeat(64)] };
  const proof = Buffer.from(dealProof).toString('hex');
  assert.deepEqual(decodeBundle(encodeBundle({ ...parts, dealProofs: [proof] })).dealProofs, [proof]);
  assert.deepEqual(decodeBundle(encodeBundle({ ...parts, dealProofs: ['zz'] })).dealProofs, [null]);
  assert.equal(encodeBundle({ ...parts, dealProofs: [null] }), encodeBundle(parts));
});
