// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PROOF OF A THEFT COUNTS ONLY WITH THE FEDERATION'S OWN KEYS (kanban #8028). The stake-lock tool verifies the signed sessions against the broadcast
// keys of the config the proof carries, and a federation's id does not bind those keys: the hash of the keys it used is held to the keys held here.
import { sha256, toHex } from '../../arena-protocol/src/hash.js';

/** The stake-lock tool's hash was compared with broadcastKeysHash below (test/broadcast-keys-real-8028.test.js). While false, no theft is judged or kept outside regtest. */
export const THEFT_KEYS_PROVEN = true;

// fedimint's consensus form of a number: BigSize (big-endian, the shortest of 1, 3, 5 or 9 bytes)
function bigSize(n) {
  if (n < 0xfd) return [n];
  const width = n <= 0xffff ? 2 : n <= 0xffffffff ? 4 : 8;
  const out = [width === 2 ? 0xfd : width === 4 ? 0xfe : 0xff];
  for (let i = width - 1; i >= 0; i--) out.push(Math.floor(n / 256 ** i) % 256);
  return out;
}

/** fedimint's consensus_hash_sha256 of BTreeMap<PeerId, PublicKey>: `keys` 33-byte keys in peer order (ids 0..n-1), as hex. */
export function broadcastKeysHash(keys) {
  const bytes = [...bigSize(keys.length)];
  keys.forEach((k, i) => bytes.push(...bigSize(i), ...k));
  return toHex(sha256(Uint8Array.from(bytes)));
}

/** Why the verifier's answer `v` says nothing for this federation, or null when it used the keys held here (`keys`, null: none). */
export function ownKeysRefusal(v, keys) {
  if (!Array.isArray(keys) || !keys.length) return 'this node holds no keys of that federation';
  if (!v || typeof v.broadcastKeysHash !== 'string') return 'the verifier gave no hash of the keys it used';
  if (v.broadcastKeysHash.toLowerCase() !== broadcastKeysHash(keys)) return 'the config in that proof carries other keys than the federation\'s';
  return null;
}
