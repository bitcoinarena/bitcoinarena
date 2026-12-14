// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT SIGNS EVERY PAGE FILE IT SERVES (kanban #4894, spec ruling 14786, §5A.3 SERVED_FOREIGN_FILE). Every answer of /site/ and /app/ - every
// path the login page or the node-origin guard loads code or markup from - carries SERVED_FILE_HEADER: the node key's BIP-340 signature over
//
//   digest = taggedHash("ARENA/v1/ServedFile", u16 len || origin (utf8) || u16 len || path (utf8) || sha256(body) (32) || release id (32) || time ms (u64 BE))
//   header = "v1 <node key hex 64> <release id hex 64> <time ms decimal> <signature hex 128>"
//
// origin   the page's origin as the browser sees it ("https://seat2.example"), no trailing slash;
// path     the file's path at that origin, decoded: "/site/<file>" ("/site/" itself is "/site/index.html") or "/app/<bundle id>/<file>";
// release  the release the node claims to serve: SHA-256 of that release's SHA256SUMS, the file its publisher's 2-of-3 set signs. Without
//          it a node could say "another release". 32 zero bytes: the node holds no SHA256SUMS (a checkout) - never a signed release;
// time     unix milliseconds. The login page and the guard refuse a time more than SERVED_FILE_SKEW_MS from their clock.
//
// The two lengths keep an origin's tail from being read as a path's head. A tuple signed this way is the node's own word: a file whose hash
// the claimed release does not list is SERVED_FOREIGN_FILE, provable by the tuple and the public release lists alone (served-file-offence).
import { taggedHash, toHex, fromHex } from './hash.js';

export const SERVED_FILE_HEADER = 'x-arena-served-file';
export const SERVED_FILE_TAG = 'ARENA/v1/ServedFile';
/** The login page and the guard take a signed time at most this far from their own clock (ruling 14786 point 2). */
export const SERVED_FILE_SKEW_MS = 5 * 60 * 1000;
export const NO_RELEASE = new Uint8Array(32);
const MOST_TEXT = 1024;

const is32 = (b) => b instanceof Uint8Array && b.length === 32;
const utf8 = (s) => new TextEncoder().encode(String(s));

/** The origin as it is signed: scheme://host[:port], lower case, no path. Throws on anything else. */
export function servedOrigin(origin) {
  const u = new URL(String(origin));
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) throw new Error('a served origin is http(s)://host[:port]');
  return u.origin.toLowerCase();
}

/** The digest the node signs. */
export function servedFileDigest({ origin, path, bodyHash, releaseId, timeMs }) {
  const o = utf8(origin), p = utf8(path);
  if (!o.length || o.length > MOST_TEXT || !p.length || p.length > MOST_TEXT || !String(path).startsWith('/')) throw new Error('a served file names an origin and an absolute path of at most 1024 bytes each');
  if (!is32(bodyHash) || !is32(releaseId)) throw new Error('a served file names a 32-byte body hash and a 32-byte release id');
  if (!Number.isSafeInteger(timeMs) || timeMs < 0) throw new Error('a served file\'s time is whole unix milliseconds');
  const m = new Uint8Array(2 + o.length + 2 + p.length + 32 + 32 + 8);
  const v = new DataView(m.buffer);
  let at = 0;
  v.setUint16(at, o.length); at += 2; m.set(o, at); at += o.length;
  v.setUint16(at, p.length); at += 2; m.set(p, at); at += p.length;
  m.set(bodyHash, at); at += 32; m.set(releaseId, at); at += 32;
  v.setBigUint64(at, BigInt(timeMs));
  return taggedHash(SERVED_FILE_TAG, m);
}

/** The header's value; `sign(digest)` answers the 64-byte BIP-340 signature of `nodeKey` (32-byte x-only). */
export function servedFileHeader({ origin, path, bodyHash, releaseId, timeMs, nodeKey, sign }) {
  if (!is32(nodeKey)) throw new Error('a served file is signed by a 32-byte node key');
  const sig = sign(servedFileDigest({ origin, path, bodyHash, releaseId, timeMs }));
  if (!(sig instanceof Uint8Array) || sig.length !== 64) throw new Error('a served-file signature is 64 bytes');
  return `v1 ${toHex(nodeKey)} ${toHex(releaseId)} ${timeMs} ${toHex(sig)}`;
}

/** The header read: { node, releaseId, timeMs, sig } (bytes) or null. */
export function parseServedFileHeader(value) {
  const m = /^v1 ([0-9a-f]{64}) ([0-9a-f]{64}) (0|[1-9][0-9]{0,15}) ([0-9a-f]{128})$/.exec(String(value ?? '').trim());
  if (!m || !Number.isSafeInteger(Number(m[3]))) return null;
  return { node: fromHex(m[1]), releaseId: fromHex(m[2]), timeMs: Number(m[3]), sig: fromHex(m[4]) };
}

/**
 * Does `value` stand for this answer? { ok, node, releaseId, timeMs, tuple, why }. `node` (32 bytes or hex) the key expected - the node the
 * browser navigated to; `nowMs` + `skewMs` the clock check (left out: no clock check, as a judge reads an old tuple); `verify(sig, digest, key)`
 * BIP-340. `tuple` is what is kept as evidence: { node, origin, path, bodyHash, releaseId, timeMs, sig } as hex/strings/numbers.
 */
export function servedFileStands(value, { origin, path, bodyHash, node = null, nowMs = null, skewMs = SERVED_FILE_SKEW_MS, verify }) {
  const h = parseServedFileHeader(value);
  if (!h) return { ok: false, why: `no ${SERVED_FILE_HEADER} header of the form "v1 <node> <release> <time ms> <signature>"` };
  const want = node == null ? null : (typeof node === 'string' ? node.toLowerCase() : toHex(node));
  if (want && want !== toHex(h.node)) return { ok: false, why: 'signed by another key than the node navigated to' };
  if (nowMs != null && Math.abs(Number(nowMs) - h.timeMs) > skewMs) return { ok: false, why: `its signed time is more than ${Math.round(skewMs / 60000)} minutes off this clock` };
  let o; try { o = servedOrigin(origin); } catch (e) { return { ok: false, why: e.message }; }
  const bh = typeof bodyHash === 'string' ? fromHex(bodyHash) : bodyHash;
  let ok = false;
  try { ok = verify(h.sig, servedFileDigest({ origin: o, path, bodyHash: bh, releaseId: h.releaseId, timeMs: h.timeMs }), h.node) === true; } catch { ok = false; }
  if (!ok) return { ok: false, why: 'the signature does not stand for this answer' };
  return { ok: true, node: h.node, releaseId: h.releaseId, timeMs: h.timeMs, why: null,
    tuple: { node: toHex(h.node), origin: o, path: String(path), bodyHash: toHex(bh), releaseId: toHex(h.releaseId), timeMs: h.timeMs, sig: toHex(h.sig) } };
}

/** The release id of a release: SHA-256 of its SHA256SUMS bytes. `sha256` injected (bytes -> 32 bytes). */
export const releaseIdOf = (sums, sha256) => (sums && sums.length ? sha256(sums) : NO_RELEASE);

// THE SUBMITTER'S HALF (kanban #4894, ruling 14786 "half to the submitter, normally the player whose guard kept the signature"): paid to a
// key-path P2TR output of a key the wallet's seed derives, so the player needs nothing but the seed to spend it later (BIP-86 tweak, no
// script path). `pointX(secret)` the x-only key, `tweakPoint(P, t)` -> { outputKey } (the page's and a seat's curve).
export const SERVED_FILE_REWARD_TAG = 'ARENA/v1/ServedFileReward';
export const servedFileRewardSecret = (seed) => taggedHash(SERVED_FILE_REWARD_TAG, seed);
export function servedFileRewardScript(seed, { pointX, tweakPoint }) {
  const P = pointX(servedFileRewardSecret(seed));
  const { outputKey } = tweakPoint(P, taggedHash('TapTweak', P));
  return Uint8Array.from([0x51, 0x20, ...outputKey]);
}
