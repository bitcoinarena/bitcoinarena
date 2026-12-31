// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ASK FOR A REFUSED LOCK'S RETURN, SIGNED BY THE KEY IT GOES BACK TO (kanban #7819, spec ruling 22276).
//
// The seats' return of a lock is a signature over its contract id alone, so a return of any lock with the same fields takes back every one of them. The
// fields are public: a stranger can make a second lock with them, and it carries the player's own refund key. So a seat signs the return of a lock no entry
// stakes only when that key asks: a BIP-340 signature over this digest, under the lock's refund key less its parity byte. Every seat that gives a share
// checks it itself. It names one lock at one outpoint of one round: used again it can only send that lock to that key.
import { taggedHash } from './hash.js';

export const RETURN_ASK_TAG = 'ARENA/v1/RefusedLockReturn';
const asked32 = (b, what) => { if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error(`the ask for a lock's return names ${what} in 32 bytes`); return b; };

/** `lockId`: the id the lock is asked by; `outpoint` { txid, outIdx }; `fields`: the lock's decoded fields (stock or Arena, a stake's point or a fee's hash). */
export function returnAskDigest({ networkId, roundId, lockId, outpoint, fields }) {
  const kind = ((fields || {}).paymentImage || {}).kind;
  if (kind !== 'point' && kind !== 'hash') throw new Error('the ask for a lock\'s return is for a stake lock or a fee lock');
  const index = new Uint8Array(8);
  new DataView(index.buffer).setBigUint64(0, BigInt(outpoint.outIdx));
  return taggedHash(RETURN_ASK_TAG, Uint8Array.from([...asked32(networkId, 'its network'), ...asked32(roundId, 'its round'), ...asked32(lockId, 'the lock'),
    ...asked32(outpoint.txid, 'its transaction'), ...index, fields.arena ? 1 : 0, kind === 'hash' ? 1 : 0]));
}
