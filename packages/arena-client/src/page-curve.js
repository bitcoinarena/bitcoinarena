// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CURVE THE PAGE BRINGS TO A SIGNER NODE.
//
// `arena-client` carries no crypto: signing, verifying and this key are
// injected. The daemons already sit on `@noble/curves` secp256k1. This is
// that same curve, loaded beside the client, so a tab can name a real
// BIP-340 key. Without it the page fetches the round and then refuses the
// signer node, and two tabs of the daily are two single-player games.
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';

const hex = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
};
const big = (b) => BigInt('0x' + hex(b));

/** The x-only public key of a secret, which is what a signer node is named by. */
export const pointX = (secret) => schnorr.getPublicKey(secret);

export const pointFromScalar = (scalar) => {
  const k = typeof scalar === 'bigint' ? scalar : big(scalar);
  if (k % secp256k1.Point.Fn.ORDER === 0n) return new Uint8Array(33);
  return secp256k1.Point.BASE.multiply(k % secp256k1.Point.Fn.ORDER).toBytes(true);
};

export const combinePoints = (terms) => {
  let sum = null;
  for (const { point, coefficient } of terms) {
    const k = (typeof coefficient === 'bigint' ? coefficient : big(coefficient))
      % secp256k1.Point.Fn.ORDER;
    if (k === 0n) continue;
    if (point.length === 33 && point.every((b) => b === 0)) continue;
    const p = secp256k1.Point.fromBytes(point).multiply(k);
    sum = sum === null ? p : sum.add(p);
  }
  return sum === null ? new Uint8Array(33) : sum.toBytes(true);
};

/** ECDSA over a 32-byte digest by a 33-byte key: a developer's ballot signature (§27A.4.1). */
export const verifyEcdsa = (sig, digest, key) => { try { return secp256k1.verify(sig, digest, key); } catch { return false; } };

// A PUBLIC ANSWER IS WORKED OUT ONCE (cards #5985, #5825): a page asks the same signature and the same bond's output key for
// every census it reads and for every seat's copy of one answer. Both are pure functions of public bytes, so the answer is kept
// under all of them. Only the lengths an honest call has are kept (32-byte messages, keys and tweaks, a 64-byte signature):
// that fixes the size of an entry, so the count bounds the bytes, and no two inputs write the same key. Everything else is
// computed as it comes. The one used longest ago goes first, so junk from a seat costs an honest answer only its next computing.
// An id is one flat string, a character a byte: a hex() built piece by piece stays in pieces in a Map, about 6 KB a signature.
const PAGE_CURVE_KEPT_MAX = 4096;
const bytesOfLength = (b, n) => b instanceof Uint8Array && b.length === n;
const keptByBytes = (answers, id, make) => {
  let got = answers.get(id);
  if (got === undefined) got = make();          // a throw keeps nothing: the next call throws again
  else answers.delete(id);
  if (got === false) return got;                // nor does a refusal: the library says false too when the check itself fails (no stack left)
  answers.set(id, got);
  if (answers.size > PAGE_CURVE_KEPT_MAX) answers.delete(answers.keys().next().value);
  return got;
};
const pageVerified = new Map(), pageTweaked = new Map();

const verifyNow = (sig, msg, key) => {
  try { return schnorr.verify(sig, msg, key); }
  catch { return false; }
};

/** BIP-340. Node adverts and receipts are schnorr under the bond key. */
export const verify = (sig, msg, key) => (bytesOfLength(sig, 64) && bytesOfLength(msg, 32) && bytesOfLength(key, 32)
  ? keptByBytes(pageVerified, String.fromCharCode(...sig, ...msg, ...key), () => verifyNow(sig, msg, key))
  : verifyNow(sig, msg, key));

export const ecdhShared = (secret, theirXOnly) => {
  const n = secp256k1.Point.Fn.ORDER;
  const d = (typeof secret === 'bigint' ? secret : big(secret)) % n;
  if (d === 0n) throw new Error('zero is not a secret key');
  const x = schnorr.utils.lift_x(big(theirXOnly)).multiply(d).toAffine().x
    .toString(16).padStart(64, '0');
  return Uint8Array.from(x.match(/../g).map((h) => parseInt(h, 16)));
};

/**
 * A BIP-340 SIGNATURE, which a Nostr event is (NIP-01).
 *
 * The page had no reason to SIGN on this curve until the wallet: its own
 * session key is Ed25519 through `crypto.subtle`, and the player key was only
 * ever a public point. NIP-47 puts a request on a relay as a signed event, so
 * this is the one operation the connection secret performs - and it signs an
 * event id, never a Bitcoin message: the two live on the same curve and mean
 * entirely different things.
 */
export const signSchnorr = (message, secret) => schnorr.sign(message, secret);

/**
 * THE TWO OPERATIONS A BOND'S OUTPUT KEY IS REBUILT WITH (the client checks each census bond itself), as a
 * seat's curve.js does them on x-only keys: Q = lift_x(P) + t*G with its parity, and the sum of lift_x(key)*coefficient.
 */
const tweakNow = (P, t) => {
  const Q = schnorr.utils.lift_x(big(P)).add(secp256k1.Point.BASE.multiply(big(t)));
  return { outputKey: schnorr.utils.pointToBytes(Q), parity: Number(Q.toAffine().y & 1n) };
};
export const bondTweakPoint = (P, t) => {
  if (!(bytesOfLength(P, 32) && bytesOfLength(t, 32))) return tweakNow(P, t);
  const got = keptByBytes(pageTweaked, String.fromCharCode(...P, ...t), () => tweakNow(P, t));
  return { outputKey: got.outputKey.slice(), parity: got.parity };   // a caller's writes reach no kept answer
};
// EVERY TERM IS PUBLIC (bond and arbitration keys, KeyAgg coefficients hashed from them), so the variable-time multiplyUnsafe
// is used, as a seat's combine does. Its answer needs no keeping here: aggregateKeys (bond-script.js) keeps it per key set.
export const bondCombine = (terms) => {
  let sum = null;
  for (const { key, coefficient } of terms) {
    const lifted = schnorr.utils.lift_x(big(key));
    const k = big(coefficient);
    if (k === 0n) throw new RangeError('invalid scalar: out of range');   // multiplyUnsafe takes 0; this curve refuses it
    const p = lifted.multiplyUnsafe(k);
    sum = sum === null ? p : sum.add(p);
  }
  return schnorr.utils.pointToBytes(sum);
};

export const pageCurve = {
  pointX, ecdhShared, pointFromScalar, combinePoints, verify, signSchnorr, bondTweakPoint, bondCombine,
};
