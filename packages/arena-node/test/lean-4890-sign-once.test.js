// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4890: a seat signed the same digest again on every ask (its own deal's signature in each claim-key run, its batch proposal on each
// GET /batch-proposal, a decline on each void ask): ~13 % of seat 2's thread in a CPU profile. SAFE: a digest asked again is not signed again.
// BIP-340 signing here draws fresh auxiliary randomness, so two signings of one digest differ: the same bytes again mean no second signing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Dkg } from '../src/dkg.js';
import { signOnce } from '../src/sign-memo.js';

test('signOnce: one signature per digest and key, valid, a copy each time', () => {
  const sk = new Uint8Array(32).fill(3), pk = schnorr.getPublicKey(sk), d = new Uint8Array(32).fill(9);
  assert.notDeepEqual(schnorr.sign(d, sk), schnorr.sign(d, sk), 'the library signs with fresh randomness');
  const a = signOnce(d, sk), b = signOnce(d, sk);
  assert.deepEqual(a, b); assert.notEqual(a, b);
  assert.ok(schnorr.verify(a, d, pk));
  const other = signOnce(new Uint8Array(32).fill(8), sk);
  assert.ok(schnorr.verify(other, new Uint8Array(32).fill(8), pk));
});

test("dealSigHex: this seat's own deal is signed once, not on every ask", () => {
  const sk = new Uint8Array(32).fill(5), pk = schnorr.getPublicKey(sk);
  const round = { pubkey: pk, identity: { secret: sk }, epoch: () => ({ mine: new Uint8Array(40).fill(1) }) };
  const epoch = new Uint8Array(32).fill(2), me = Buffer.from(pk).toString('hex');
  const a = Dkg.prototype.dealSigHex.call({ round }, epoch, me);
  for (let i = 0; i < 5; i++) assert.equal(Dkg.prototype.dealSigHex.call({ round }, epoch, me), a, 'signed again');
});

test('a season read signs each round account once, also past the shared memo (signMemo with its own cap)', async () => {
  const { signMemo } = await import('../src/sign-memo.js');
  const sk = new Uint8Array(32).fill(6);
  const season = signMemo(65536);
  const ds = Array.from({ length: 6000 }, (_, i) => { const d = new Uint8Array(32); new DataView(d.buffer).setUint32(0, i); return d; });
  const first = ds.map((d) => Buffer.from(season(d, sk)).toString('hex'));
  const again = ds.map((d) => Buffer.from(season(d, sk)).toString('hex'));
  assert.deepEqual(again, first, 'a round account was signed again');
});
