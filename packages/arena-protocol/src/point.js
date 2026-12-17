// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE ANSWER TO "IS THIS A KEY?" (kanban #1489, #1675). A key that is paid an output of a round's settlement transaction - a
// website's frontendPk, a donation recipient, a claim key, a purchase's payee or reserve key - must be a secp256k1 point: the
// settlement tool parses every payout key as a point, so one 0x02/0x03 || 32 bytes that is no point makes the round's ONE
// settlement transaction unbuildable for every entry in it. A prefix check alone let 0x02 || 0xff*32 through; every such
// check now asks this module.
import { toHex } from './hash.js';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const SQRT_EXP = (P + 1n) / 4n;
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const bigOf = (x) => { let v = 0n; for (const b of x) v = (v << 8n) | BigInt(b); return v; };

// Strictly bounded LRU cache (kanban #4908) so repeated validation of known pubkeys skips BigInt modpow
// while random attacker-supplied 32-byte keys cannot exhaust memory.
export const ON_CURVE_CACHE_MAX = 8192;
const onCurveCache = new Map();

export function onCurveCacheSize() {
  return onCurveCache.size;
}

/** Is `x` (32 bytes) the x coordinate of a secp256k1 point (BIP340 lift_x)? */
export function onCurveX(x) {
  if (!(x instanceof Uint8Array) || x.length !== 32) return false;
  const key = toHex(x);
  const hit = onCurveCache.get(key);
  if (hit !== undefined) {
    onCurveCache.delete(key);
    onCurveCache.set(key, hit);
    return hit;
  }
  const v = bigOf(x);
  let ok = false;
  if (v < P) {
    const v2 = (v * v) % P;
    const c = ((v2 * v) % P + 7n) % P;
    const y = modpow(c, SQRT_EXP, P);
    ok = (y * y) % P === c;
  }
  if (onCurveCache.size >= ON_CURVE_CACHE_MAX) {
    onCurveCache.delete(onCurveCache.keys().next().value);
  }
  onCurveCache.set(key, ok);
  return ok;
}

/** Is `k` a 33-byte compressed secp256k1 point: 0x02 or 0x03, then an x on the curve? */
export const isCompressedPoint = (k) => k instanceof Uint8Array && k.length === 33 && (k[0] === 0x02 || k[0] === 0x03) && onCurveX(k.subarray(1));
