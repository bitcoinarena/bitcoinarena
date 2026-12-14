// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// BIP-340 Schnorr verify, sign, and x-only public key derivation backed by libsecp256k1 WASM
// (tiny-secp256k1@2.2.5) with SHA-256 binary integrity check and clean pure-JS fallback
// (@noble/curves/secp256k1.js) (kanban #4910).
//
// Security invariants:
// 1. Pinned version (tiny-secp256k1@2.2.5) with runtime SHA-256 verification of lib/secp256k1.wasm
//    before instantiation. Any mismatch or load error falls back to @noble/curves/secp256k1.js.
// 2. Constant-time libsecp256k1 C implementation inside the WebAssembly sandbox for signing/keygen.
// 3. Exact accept/reject parity with @noble/curves/secp256k1.js across all BIP-340 test vectors
//    and randomized/edge-case inputs (verified by test/schnorr-wasm-4910.test.js).
// 4. Non-32-byte messages fall back to @noble/curves/secp256k1.js (tiny-secp256k1 BIP-340 takes 32-byte h).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { schnorr as nobleSchnorr } from '@noble/curves/secp256k1.js';

export const TINY_SECP256K1_VERSION = '2.2.5';
export const TINY_SECP256K1_WASM_SHA256 = 'd5238297a4dc75c761f0cf0057d3f55e014ea84992d935869a46ad4f0df31ada';

function loadWasm() {
  if (process.env.ARENA_SCHNORR_PURE_JS === '1') return null;
  try {
    const req = createRequire(import.meta.url);
    const entryPath = req.resolve('tiny-secp256k1');
    // entryPath is .../tiny-secp256k1/lib/cjs/index.cjs -> package root is two levels up
    const pkgDir = dirname(dirname(dirname(entryPath)));
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    if (pkg.version !== TINY_SECP256K1_VERSION) {
      console.warn(`[schnorr] tiny-secp256k1 version ${pkg.version} !== pinned ${TINY_SECP256K1_VERSION}; using pure-JS fallback`);
      return null;
    }
    const wasmPath = join(pkgDir, 'lib', 'secp256k1.wasm');
    const gotHash = createHash('sha256').update(readFileSync(wasmPath)).digest('hex');
    if (gotHash !== TINY_SECP256K1_WASM_SHA256) {
      console.warn(`[schnorr] tiny-secp256k1 WASM sha256 mismatch (${gotHash}); using pure-JS fallback`);
      return null;
    }
    const mod = req('tiny-secp256k1');
    if (typeof mod.verifySchnorr !== 'function' || typeof mod.signSchnorr !== 'function' || typeof mod.xOnlyPointFromScalar !== 'function') {
      return null;
    }
    return mod;
  } catch {
    return null;
  }
}

const wasm = loadWasm();

/** Active backend name: 'wasm' or 'js'. */
export function schnorrBackend() {
  return wasm !== null ? 'wasm' : 'js';
}

/** BIP-340 Schnorr verify: (signature, message, publicKey) -> boolean. Never throws on invalid bytes. */
export function verifySchnorr(signature, message, publicKey) {
  if (!(signature instanceof Uint8Array) || !(message instanceof Uint8Array) || !(publicKey instanceof Uint8Array)) {
    return false;
  }
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  if (wasm !== null && message.length === 32) {
    try {
      return wasm.verifySchnorr(message, publicKey, signature) === true;
    } catch {
      return false;
    }
  }
  try {
    return nobleSchnorr.verify(signature, message, publicKey) === true;
  } catch {
    return false;
  }
}

/** BIP-340 Schnorr sign: (message, secretKey, auxRand?) -> Uint8Array(64). */
export function signSchnorr(message, secretKey, auxRand) {
  if (wasm !== null && message instanceof Uint8Array && message.length === 32
      && secretKey instanceof Uint8Array && secretKey.length === 32
      && (auxRand === undefined || (auxRand instanceof Uint8Array && auxRand.length === 32))) {
    const out = auxRand === undefined
      ? wasm.signSchnorr(message, secretKey)
      : wasm.signSchnorr(message, secretKey, auxRand);
    // Return a tight Uint8Array(64) (same constructor as @noble/curves).
    return out.constructor === Uint8Array && out.buffer.byteLength === 64 ? out : new Uint8Array(out);
  }
  return auxRand === undefined
    ? nobleSchnorr.sign(message, secretKey)
    : nobleSchnorr.sign(message, secretKey, auxRand);
}

/** BIP-340 x-only public key from 32-byte secret scalar -> Uint8Array(32). */
export function getPublicKeySchnorr(secretKey) {
  if (wasm !== null && secretKey instanceof Uint8Array && secretKey.length === 32) {
    const out = wasm.xOnlyPointFromScalar(secretKey);
    return out.constructor === Uint8Array && out.buffer.byteLength === 32 ? out : new Uint8Array(out);
  }
  return nobleSchnorr.getPublicKey(secretKey);
}

/** Drop-in replacement for `import { schnorr } from '@noble/curves/secp256k1.js'`. */
export const schnorr = Object.freeze({
  verify: verifySchnorr,
  sign: signSchnorr,
  getPublicKey: getPublicKeySchnorr,
  utils: nobleSchnorr.utils,
});
