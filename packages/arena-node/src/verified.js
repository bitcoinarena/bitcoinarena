// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNATURE CHECKED ONCE IS NOT CHECKED AGAIN (kanban #576, measured 2026-10-23 with 20 market bots: a seat verifies the same
// donation set, seating and batch-certificate signatures over and over - each pass of its timers re-reads what it holds).
// A verification is a pure function of (signature, message, key), so its answer - true or false - is kept under all three,
// in one bounded map per curve: at most KEEP answers, the oldest dropped first. A malformed input throws inside and is false,
// exactly as at the call sites this replaces.
import { schnorr } from '@noble/curves/secp256k1.js';
import { verifyEd25519Compat } from './ed25519.js';
import { createHash } from 'node:crypto';

const KEEP = 16384;
const bytes = (x) => (x instanceof Uint8Array ? x : null);

function kept(verify) {
  const answers = new Map();
  return (sig, msg, key) => {
    const s = bytes(sig), m = bytes(msg), k = bytes(key);
    // anything but three byte strings is checked as it comes and not kept (the verifier decides what it accepts)
    if (!s || !m || !k) { try { return verify(sig, msg, key); } catch { return false; } }
    const q = `${Buffer.from(s.buffer, s.byteOffset, s.byteLength).toString('base64')}.${Buffer.from(m.buffer, m.byteOffset, m.byteLength).toString('base64')}.${Buffer.from(k.buffer, k.byteOffset, k.byteLength).toString('base64')}`;
    const had = answers.get(q);
    if (had !== undefined) return had;
    let ok = false;
    try { ok = !!verify(s, m, k); } catch { ok = false; }
    answers.set(q, ok);
    if (answers.size > KEEP) answers.delete(answers.keys().next().value);
    return ok;
  };
}

/** schnorr.verify (BIP-340), kept. */
export const verifySchnorrKept = kept((sig, msg, key) => schnorr.verify(sig, msg, key));
/** ed25519.verify (native OpenSSL fast path + noble parity fallback), kept. */
export const verifyEd25519Kept = kept((sig, msg, key) => verifyEd25519Compat(sig, msg, key));

/**
 * A SEAT'S OWN HELD SIGNATURES, CHECKED ONCE (kanban #3947, audit gossip a9 r2-1, gap in #2806): GET /served verified every FINAL the
 * seat holds in the window on each request whose window differed by one millisecond - the #2912 door cache answers only the same
 * query - so a stranger moving `to` per request held the seat's thread 5.6 s per GET (3,600 FINALs). A verifier of its own, for the
 * seat's own held rows only (no peer's answer reaches it, so none can push them out): the answer is kept under a digest of the
 * signature, message and key, at most `keep` answers, the one used longest ago dropped first. Room for a 14-day window of a busy seat.
 */
export function keptVerifierOf(verify, keep) {
  const answers = new Map();
  return (sig, msg, key) => {
    const s = bytes(sig), m = bytes(msg), k = bytes(key);
    if (!s || !m || !k) { try { return verify(sig, msg, key); } catch { return false; } }
    const h = createHash('sha256');
    for (const x of [s, m, k]) { const n = Buffer.alloc(4); n.writeUInt32BE(x.length); h.update(n).update(x); }   // each length first: no two triples share an input
    const q = h.digest('base64');
    const had = answers.get(q);
    if (had !== undefined) { answers.delete(q); answers.set(q, had); return had; }
    let ok = false;
    try { ok = !!verify(s, m, k); } catch { ok = false; }
    answers.set(q, ok);
    if (answers.size > keep) answers.delete(answers.keys().next().value);
    return ok;
  };
}
