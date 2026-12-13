// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';

/**
 * THE SAME DIGEST IS SIGNED ONCE (kanban #4890): a seat signed the same answers again on every ask - its own deal's signature in each claim-key
 * run, its batch proposal on each GET /batch-proposal, a batch decline on each void ask, a lock statement on each GET /order-locks - each a
 * BIP-340 sign plus the library's own verify of it (~13 % of seat 2's thread in a CPU profile, 2026-12-13). Any valid signature of a digest
 * under the key is as good as another, so the one made first is handed out again. Per memo and secret key, the newest `cap` digests kept.
 */
export function signMemo(cap = 4096) {
  const memos = new WeakMap();
  return (digest, secret) => {
    let m = memos.get(secret);
    if (!m) { m = new Map(); memos.set(secret, m); }
    const k = toHex(digest);
    let s = m.get(k);
    if (s === undefined) {
      s = schnorr.sign(digest, secret);
      m.set(k, s);
      if (m.size > cap) m.delete(m.keys().next().value);
    }
    return s.slice();
  };
}
/** The shared memo of the seat's own answers (dkg, order-batch, lock statements). */
export const signOnce = signMemo(4096);
