// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The native Ed25519 path must not decide small-order or non-canonical input (kanban #5229). Newer OpenSSL accepts
// A = identity, R = identity, S = 0 for any message; this test does not depend on the OpenSSL version: it checks
// the shape gate in front of the native path, and parity with noble on random valid and mutated signatures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import * as mod from '../src/ed25519.js';

const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;
const toLE = (n) => {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return b;
};
const sigOf = (R, S) => { const s = new Uint8Array(64); s.set(R, 0); s.set(S, 32); return s; };
const nobleStrict = (sig, msg, pk) => { try { return ed25519.verify(sig, msg, pk, { zip215: false }); } catch { return false; } };
const nobleDefault = (sig, msg, pk) => { try { return ed25519.verify(sig, msg, pk); } catch { return false; } };

test('#5229 the native shape gate exists and admits a valid signature', () => {
  assert.equal(typeof mod.ed25519NativeEligible, 'function', 'ed25519NativeEligible must be exported');
  const sk = randomBytes(32);
  const pk = ed25519.getPublicKey(sk);
  const sig = ed25519.sign(new Uint8Array([1, 2, 3]), sk);
  assert.equal(mod.ed25519NativeEligible(sig, pk), true);
});

test('#5229 the gate refuses all 8 small-order points as A and as R', () => {
  const gate = mod.ed25519NativeEligible;
  assert.equal(typeof gate, 'function');
  const T8 = ed25519.Point.fromBytes(hex('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a'));
  const sk = new Uint8Array(32).fill(9);
  const pk = ed25519.getPublicKey(sk);
  const good = ed25519.sign(new Uint8Array([7]), sk);
  let cur = ed25519.Point.ZERO;
  const seen = new Set();
  for (let i = 0; i < 8; i++) {
    for (const t of [cur, cur.negate()]) {
      const b = t.toBytes();
      assert.ok(t.isSmallOrder());
      seen.add(Buffer.from(b).toString('hex'));
      assert.equal(gate(good, b), false, `small-order A ${Buffer.from(b).toString('hex')} passed the gate`);
      assert.equal(gate(sigOf(b, good.subarray(32)), pk), false, `small-order R ${Buffer.from(b).toString('hex')} passed`);
    }
    cur = cur.add(T8);
  }
  assert.equal(seen.size, 8);
  // the order-4 point with sign bit 0 and the all-zero encoding are the same point
  assert.equal(gate(good, new Uint8Array(32)), false);
});

test('#5229 the gate refuses non-canonical A and R and S >= L', () => {
  const gate = mod.ed25519NativeEligible;
  assert.equal(typeof gate, 'function');
  const sk = new Uint8Array(32).fill(11);
  const pk = ed25519.getPublicKey(sk);
  const good = ed25519.sign(new Uint8Array([8]), sk);
  const nonCanon = [
    'ed' + 'ff'.repeat(30) + '7f', // y = p
    'ee' + 'ff'.repeat(30) + '7f', // y = p + 1
    'ff'.repeat(31) + '7f', // y = 2^255 - 1
    'ed' + 'ff'.repeat(31), // y = p, sign 1
    '01' + '00'.repeat(30) + '80', // y = 1, x = 0 with sign 1
    'ec' + 'ff'.repeat(31), // y = p - 1, x = 0 with sign 1
  ];
  for (const h of nonCanon) {
    assert.equal(gate(good, hex(h)), false, `non-canonical A ${h} passed`);
    assert.equal(gate(sigOf(hex(h), good.subarray(32)), pk), false, `non-canonical R ${h} passed`);
  }
  for (const S of [L, L + 1n, (1n << 253n) - 1n, (1n << 256n) - 1n]) {
    assert.equal(gate(sigOf(good.subarray(0, 32), toLE(S)), pk), false, `S = ${S} passed`);
  }
  assert.equal(gate(sigOf(good.subarray(0, 32), toLE(L - 1n)), pk), true, 'S = L - 1 is canonical');
});

test('#5229 A=id, R=id, S=0 is refused on every path whatever OpenSSL does', () => {
  const ID = hex('01' + '00'.repeat(31));
  const sig = hex('01' + '00'.repeat(63));
  for (const m of [new Uint8Array(0), new TextEncoder().encode('any message'), randomBytes(64)]) {
    assert.equal(mod.verifyEd25519(sig, m, ID), false);
    assert.equal(mod.verifyEd25519Strict(sig, m, ID), nobleStrict(sig, m, ID));
    assert.equal(mod.verifyEd25519Strict(sig, m, ID), false);
    assert.equal(mod.verifyEd25519Compat(sig, m, ID), nobleDefault(sig, m, ID));
  }
});

test('#5229 parity with noble on random valid and bit-flipped signatures', () => {
  for (let i = 0; i < 200; i++) {
    const sk = randomBytes(32);
    const pk = ed25519.getPublicKey(sk);
    const msg = randomBytes(1 + (i % 64));
    const sig = ed25519.sign(msg, sk);
    const variants = [[sig, pk]];
    const s2 = new Uint8Array(sig); s2[i % 64] ^= 1 << (i % 8); variants.push([s2, pk]);
    const k2 = new Uint8Array(pk); k2[i % 32] ^= 1 << (i % 8); variants.push([sig, k2]);
    for (const [s, k] of variants) {
      assert.equal(mod.verifyEd25519Strict(s, msg, k), nobleStrict(s, msg, k));
      assert.equal(mod.verifyEd25519Compat(s, msg, k), nobleDefault(s, msg, k));
      if (mod.verifyEd25519(s, msg, k)) assert.equal(nobleStrict(s, msg, k), true);
    }
  }
});
