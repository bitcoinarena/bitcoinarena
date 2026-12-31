// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A page's storage with one kept stake lock and its fee lock in it, as saveLock writes them (kanban #7819: the page signs only for a lock in its record).
import { saveLock } from '../src/page-lock.js';
import { pageCurve } from '../src/page-curve.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';

const b32 = (n) => new Uint8Array(32).fill(n);

export const tabStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };

/** `preimage`: the stake's secret; the stake lock's image is pageCurve.pointFromScalar of it. */
export async function keepLock(storage, { roundId, playerPubkey, lock, fee, preimage = b32(0x09) }) {
  const dealt = await dealHandout({ preimage, signerNodes: [0x21, 0x22].map((n) => pageCurve.pointX(b32(n))), roundId, playerPubkey, ephemeralSecret: b32(0x08), ephemeralPubkey: pageCurve.pointX(b32(0x08)), coefficients: [7n], needed: 2, curve: pageCurve });
  if (!dealt.ok) throw new Error(dealt.why);
  saveLock(storage, { roundId, playerPubkey, stake: { preimage, body: encodeHandout(dealt.handout) }, lock: { ...lock, feeLock: { ...fee, preimage: b32(0x67) } } });
  return storage;
}
