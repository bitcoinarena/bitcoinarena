// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5527: the start-up heap peak that sets a seat's RSS. Every allocation sampled on an isolated copy of a testnet4 seat around the
// peak: the attested sweep decoded the same contracts again on every pass, and every view's link check copied each header's hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodedContract, DECODED_KEPT_MAX } from '../src/settlement.js';
import { viewLinks } from '../src/chain-rpc.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { blockHashOf, follows, chainWork } from '../../arena-protocol/src/chain.js';
import { contractFor } from './window-fixture.js';

const nodes = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];

test('settlement: one decode per stored contract, equal to a fresh decode; a contract that does not decode still throws', () => {
  const a = encodeRoundContract({ ...contractFor(nodes), startTimeMs: 1000n, entryCloseMs: 900n });
  const b = encodeRoundContract({ ...contractFor(nodes), startTimeMs: 2000n, entryCloseMs: 900n });
  const ca = decodedContract(Buffer.from(a));
  assert.equal(decodedContract(new Uint8Array(a)), ca, 'the same bytes, a Buffer or a Uint8Array, give the kept decode');
  assert.deepEqual(ca, decodeRoundContract(new Uint8Array(a)));
  assert.notEqual(decodedContract(b), ca);
  assert.equal(decodedContract(b).startTimeMs, 2000n);
  assert.throws(() => decodedContract(new Uint8Array([1, 2, 3])));
  assert.ok(DECODED_KEPT_MAX >= 10000, 'holds the ~10,000 attested rounds a seat sweeps');
});

test('settlement reads every stored contract through the kept decode (no decode per read left)', () => {
  const src = readFileSync(new URL('../src/settlement.js', import.meta.url), 'utf8');
  assert.equal((src.match(/decodeRoundContract\(/g) || []).length, 1, 'only decodedContract itself decodes');
});

const headerAfter = (prev, nonce) => {
  const h = new Uint8Array(80);
  if (prev) h.set(blockHashOf(prev), 4);
  h[76] = nonce;
  return h;
};

test('header links: checked in place, the same answers as before, a header changed in place is hashed again', () => {
  const h0 = headerAfter(null, 1), h1 = headerAfter(h0, 2), h2 = headerAfter(h1, 3);
  assert.equal(follows(h0, h1), true);
  assert.equal(follows(h1, h2), true);
  assert.equal(follows(h0, h2), false);
  assert.equal(viewLinks({ blocks: [h0, h1, h2].map((header) => ({ header })) }), true);
  assert.equal(viewLinks({ blocks: [h0, h2].map((header) => ({ header })) }), false);
  const before = blockHashOf(h0);
  h0[76] = 9;   // changed in place: its kept hash is not used
  assert.notDeepEqual(blockHashOf(h0), before);
  assert.equal(follows(h0, h1), false);
  const hash = blockHashOf(h1); hash.reverse();
  assert.equal(follows(h1, h2), true, 'a caller that reverses its copy does not change the kept hash');
  assert.equal(chainWork([h1, h0]).ok, false);
});
