// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Native OpenSSL Ed25519 verification via node:crypto with a strictly bounded LRU KeyObject cache (kanban #4907).
//
// Security invariant (kanban #5229):
// - The native path may only ACCEPT. It is used only when the input passes the shape gate below (S < L, A and R
//   canonically encoded, neither A nor R one of the 8 small-order points). Under that gate a native `true` means the
//   cofactorless equation [S]B == R + [h]A holds on canonical bytes, which implies the cofactored check noble makes,
//   so `native === true` implies `noble({ zip215: false }) === true` and `noble() === true`.
// - We do NOT rely on OpenSSL to reject small-order or non-canonical points: measured 12-17, OpenSSL 3.6.2 (Node 25)
//   accepts A = identity, R = identity, S = 0 for any message, while OpenSSL 3.5.9 (Node 24) rejects it.
// - Input outside the gate, and every native `false`, goes to `@noble/curves/ed25519.js`, so every esoteric edge case
//   (small-order R, mixed-order A, non-canonical encodings under ZIP-215) matches noble bit-for-bit: no consensus split
//   across nodes or OpenSSL versions. `verifyEd25519` (native only, manifests) refuses input outside the gate.
// - KeyObject cache is strictly bounded (LRU, max ED25519_KEY_CACHE_MAX) to prevent memory-exhaustion DoS from
//   attacker-supplied random 32-byte keys.
import { createPublicKey, verify } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const STRICT = Object.freeze({ zip215: false });

export const ED25519_KEY_CACHE_MAX = 4096;
const keyCache = new Map();

function cachedPublicKey(key) {
  const id = toHex(key);
  let pub = keyCache.get(id);
  if (pub !== undefined) {
    // Refresh LRU order.
    keyCache.delete(id);
    keyCache.set(id, pub);
    return pub;
  }
  const der = Buffer.allocUnsafe(SPKI_ED25519.length + 32);
  SPKI_ED25519.copy(der, 0);
  der.set(key, SPKI_ED25519.length);
  pub = createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (keyCache.size >= ED25519_KEY_CACHE_MAX) {
    const oldest = keyCache.keys().next().value;
    keyCache.delete(oldest);
  }
  keyCache.set(id, pub);
  return pub;
}

// The 8 small-order points of edwards25519 in their canonical encodings (y little-endian, sign of x in bit 255).
const SMALL_ORDER = new Set([
  '0100000000000000000000000000000000000000000000000000000000000000', // identity
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', // order 2
  '0000000000000000000000000000000000000000000000000000000000000000', // order 4
  '0000000000000000000000000000000000000000000000000000000000000080', // order 4
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', // order 8
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85', // order 8
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', // order 8
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa', // order 8
]);
// L = 2^252 + 27742317777372353535851937790883648493, little-endian.
const L_LE = Uint8Array.from(Buffer.from('edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010', 'hex'));

/** A point encoding is canonical when y < p (p = 2^255 - 19) and x = 0 does not carry sign bit 1 (y = 1 or y = p - 1). */
function canonicalPoint(b, off) {
  const top = b[off + 31] & 0x7f;
  let ff = top === 0x7f;
  for (let i = 1; ff && i < 31; i++) ff = b[off + i] === 0xff;
  if (ff && b[off] >= 0xed) return false; // y >= p
  if ((b[off + 31] & 0x80) === 0) return true;
  // sign bit set: x must not be 0, i.e. y must not be 1 or p - 1
  if (top !== 0x7f && top !== 0) return true;
  let rest1 = true;
  for (let i = 1; rest1 && i < 31; i++) rest1 = b[off + i] === 0;
  if (top === 0 && rest1 && b[off] === 1) return false; // y = 1
  if (ff && b[off] === 0xec) return false; // y = p - 1
  return true;
}

/** S < L (little-endian compare). */
function scalarBelowL(sig) {
  for (let i = 31; i >= 0; i--) {
    const s = sig[32 + i];
    if (s !== L_LE[i]) return s < L_LE[i];
  }
  return false; // S == L
}

/**
 * The shape gate for the native path (kanban #5229): S < L, A and R canonical, neither small-order.
 * Input that fails it is never decided by OpenSSL.
 */
export function ed25519NativeEligible(signature, key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  if (!scalarBelowL(signature)) return false;
  if (!canonicalPoint(key, 0) || !canonicalPoint(signature, 0)) return false;
  if (SMALL_ORDER.has(toHex(key)) || SMALL_ORDER.has(toHex(signature.subarray(0, 32)))) return false;
  return true;
}

/** Current number of cached KeyObjects (for bounded-cache tests). */
export function ed25519KeyCacheSize() {
  return keyCache.size;
}

/** Pure node:crypto Ed25519 verify (used for game manifests, §0A.3). */
export function verifyEd25519(signature, digest, key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  if (!(digest instanceof Uint8Array)) return false;
  if (!ed25519NativeEligible(signature, key)) return false;
  try {
    return verify(null, digest, cachedPublicKey(key), signature);
  } catch {
    return false;
  }
}

/**
 * Drop-in fast path for `ed25519.verify(sig, msg, key, { zip215: false })`.
 * Fast-accepts on OpenSSL (`node:crypto`) for input that passes the shape gate; falls back to noble on `false` for exact edge-case parity.
 */
export function verifyEd25519Strict(signature, message, key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  if (!(message instanceof Uint8Array)) return false;
  if (ed25519NativeEligible(signature, key)) {
    try {
      if (verify(null, message, cachedPublicKey(key), signature)) return true;
    } catch { /* fall through to noble */ }
  }
  try {
    return ed25519.verify(signature, message, key, STRICT);
  } catch {
    return false;
  }
}

/**
 * Drop-in fast path for `ed25519.verify(sig, msg, key)` (default ZIP-215 mode).
 * Fast-accepts on OpenSSL (`node:crypto`) for input that passes the shape gate; falls back to noble on `false` for exact edge-case parity.
 */
export function verifyEd25519Compat(signature, message, key) {
  if (!(key instanceof Uint8Array) || key.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  if (!(message instanceof Uint8Array)) return false;
  if (ed25519NativeEligible(signature, key)) {
    try {
      if (verify(null, message, cachedPublicKey(key), signature)) return true;
    } catch { /* fall through to noble */ }
  }
  try {
    return ed25519.verify(signature, message, key);
  } catch {
    return false;
  }
}
