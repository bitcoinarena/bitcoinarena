// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE SIGNS WHAT IT SERVES (kanban #3975, #3925 step 1, spec §25B.7): every answer of GET /play/<round_id> and GET /asset/<sha256> carries
// the header SERVED_HEADER with the node key's BIP-340 signature over (what was asked, SHA-256 of the body, time). So a body that does not
// hash into the game's signed manifest, kept with this header, is the node's own word - a portable proof (the slash of §25B.7 is a later
// step, #3983; this is the bytes it will read).
//
//   digest = taggedHash("ARENA/v1/Served", kind (1 byte) || subject (32) || sha256(body) (32) || time (u64 BE, unix seconds))
//   kind 1 = a /play answer, subject the round id; kind 2 = an /asset answer, subject the asset's hash;
//   kind 3 = an /app/<bundle id>/<path> answer (kanban #3997, spec §24C.2 "also on /app/"), subject SHA-256 of "/app/<bundle id>/<path>"
//   header = "v1 <node key hex 64> <time decimal> <signature hex 128>"
//
// The kind byte keeps a /play answer from being read as an /asset answer of the same 32 bytes.
import { taggedHash } from './hash.js';

export const SERVED_HEADER = 'x-arena-served';
export const SERVED_TAG = 'ARENA/v1/Served';
export const SERVED_KIND = Object.freeze({ PLAY: 1, ASSET: 2, APP: 3 });

const is32 = (b) => b instanceof Uint8Array && b.length === 32;

/** The digest the node signs. `time` is whole unix seconds, 0 to 2^53-1. */
export function servedDigest({ kind, subject, bodyHash, time }) {
  if (kind !== SERVED_KIND.PLAY && kind !== SERVED_KIND.ASSET && kind !== SERVED_KIND.APP) throw new Error('a served answer is a /play (1), an /asset (2) or an /app/ (3) answer');
  if (!is32(subject) || !is32(bodyHash)) throw new Error('a served answer names a 32-byte subject and a 32-byte body hash');
  if (!Number.isSafeInteger(time) || time < 0) throw new Error('a served answer\'s time is whole unix seconds');
  const m = new Uint8Array(1 + 32 + 32 + 8);
  m[0] = kind; m.set(subject, 1); m.set(bodyHash, 33);
  new DataView(m.buffer).setBigUint64(65, BigInt(time));
  return taggedHash(SERVED_TAG, m);
}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));

/** The header's value: `sign(digest)` answers the 64-byte BIP-340 signature with `nodeKey` (32-byte x-only key). */
export function servedHeader({ kind, subject, bodyHash, time, nodeKey, sign }) {
  if (!is32(nodeKey)) throw new Error('a served answer is signed by a 32-byte node key');
  const sig = sign(servedDigest({ kind, subject, bodyHash, time }));
  if (!(sig instanceof Uint8Array) || sig.length !== 64) throw new Error('a served signature is 64 bytes');
  return `v1 ${hex(nodeKey)} ${time} ${hex(sig)}`;
}

/** The header read: { node, time, sig } or null when it is not "v1 <64 hex> <decimal> <128 hex>". */
export function parseServedHeader(value) {
  const m = /^v1 ([0-9a-f]{64}) (0|[1-9][0-9]{0,15}) ([0-9a-f]{128})$/.exec(String(value ?? ''));
  if (!m || !Number.isSafeInteger(Number(m[2]))) return null;
  return { node: unhex(m[1]), time: Number(m[2]), sig: unhex(m[3]) };
}

/**
 * Whether `value` is a node's signature over this answer: { ok, node, time, why }. `verify(sig, digest, key)` is BIP-340; `node` (32 bytes,
 * optional) the key expected. A header that stands for a body whose hash is not the one the manifest names is the proof of §25B.7.
 */
export function servedStands(value, { kind, subject, bodyHash, node = null, verify }) {
  const h = parseServedHeader(value);
  if (!h) return { ok: false, why: `no ${SERVED_HEADER} header of the form "v1 <node> <time> <signature>"` };
  if (node && hex(node) !== hex(h.node)) return { ok: false, why: 'signed by another node key than the one asked' };
  let ok = false;
  try { ok = verify(h.sig, servedDigest({ kind, subject, bodyHash, time: h.time }), h.node) === true; } catch { ok = false; }
  return ok ? { ok: true, node: h.node, time: h.time, why: null } : { ok: false, why: 'the signature does not stand for this answer' };
}
