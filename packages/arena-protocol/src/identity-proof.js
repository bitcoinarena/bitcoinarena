// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S KEY, PROVEN AT THE ADDRESS IT WAS ASKED AT (kanban #3800, RULED 2026-11-26 on the #3730 PR's open point; protocol 34).
//
// GET /identity?nonce=<fresh 32 bytes> answers the seat's BIP-340 signature over identityProofDigest(nonce) (kanban #2982/#3253). That digest
// names only the nonce, so a box that passes the ask on to a round seat's public door hands back the seat's real signature, and the box's own
// path "proves" the seat's key: one extra voice where the link does not name the real seat (the limit #3730 left, kanban #3773).
//
// So the seat also signs the address it was asked at: identityBoundDigest(nonce, at), `at` the Host of the request as the seat got it (host
// and port as a URL's `host` spells them, lower case). The asker checks that `at` is the host it asked. A relay that reaches the seat by the
// seat's own public name (a tunnel, a CDN: the name routes the request) gets a proof bound to the seat's host, never its own.
//
// What it cannot stop: a seat reachable on a raw address (an IP and port, no name in front) takes any Host a relay sends, and signs that.
// The Host header is the only word of the address the seat has: X-Forwarded-Host is not read, because a relay sets it through every proxy.
//
// The answer keeps the unbound signature beside the bound one (rounds below 34 and older pages read it, as today); the page counts a key's
// voice for a URL of a round of 34+ only with the bound proof (seat-identity.js `bound`), and rounds below 34 keep today's rule.
import { taggedHash, toHex, fromHex } from './hash.js';
import { utf8Encode } from './utf8.js';

export const IDENTITY_BOUND_VERSION = 34;
/** Whether a round of protocol version `v` counts a seat's voice for a URL only with a proof bound to that URL's host (kanban #3800). */
export const bindsIdentity = (v) => Number.isInteger(Number(v)) && Number(v) >= IDENTITY_BOUND_VERSION;

/**
 * A host as both sides spell it: lower case, the name without trailing dots, the port kept where one is named (a URL's `host`, a request's
 * Host header). '' for nothing.
 */
export function identityHostKey(host) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) return h;                       // an IPv6 literal, [..] and an optional port, as it is
  const m = /^(.*?)(:\d+)?$/.exec(h);
  return m[1].replace(/\.+$/, '') + (m[2] || '');
}

/** The bound digest: the nonce (32 bytes, fixed, so the two parts cannot be shifted into each other) then the host key's UTF-8. */
export function identityBoundDigest(nonce, at) {
  if (!(nonce instanceof Uint8Array) || nonce.length !== 32) throw new Error('an identity proof is over a 32-byte nonce');
  const host = utf8Encode(identityHostKey(at));
  const msg = new Uint8Array(32 + host.length);
  msg.set(nonce, 0); msg.set(host, 32);
  return taggedHash('ARENA/v1/NodeIdentityProofAt', msg);
}

// A SEAT'S KEY, PROVEN AT THE EXACT URL ASKED (kanban #5212, the #3751 ruling of 2026-12-16, rule 2; 2.0 line, not a protocol version).
//
// GET /identity?nonce=<32 bytes hex>&url=<the URL the asker asked, origin + path> answers, beside today's fields, the seat's BIP-340
// signature by its node key over identityAtDigest(nonce, url, time):
//
//   tagged_hash("ARENA/v1/IdentityAt", nonce || url || time)
//     nonce  32 bytes, the asker's fresh nonce as given (fixed length)
//     url    the UTF-8 of identityUrlKey(url): "<scheme>://<host><path>", scheme http or https (a ws/wss URL is spelled http/https), host
//            as identityHostKey spells it (lower case, no trailing dot, a port only where the URL names a non-default one), path without
//            trailing slashes ('' for the root), no query, no fragment; at most IDENTITY_URL_MAX bytes
//     time   8 bytes, unsigned big-endian: the seat's clock in whole seconds since 1970 when it signed
//
// Both ends are of fixed length, so the URL between them cannot be shifted into either. The answer carries `url` (the key signed), `time`
// (the seconds, a number) and `urlSig` (64 bytes hex). verifyIdentityAt is the asker's check: the URL it asked, its own nonce, and a time
// within IDENTITY_AT_SKEW_S of its own clock - a proof for another URL, another nonce, or more than 5 minutes off is not a proof.
//
// What the seat checks before it signs: the URL's host is the Host the ask came in by (identityHostKey, never X-Forwarded-Host - #3800).
// Its path the seat cannot see: the live layout (one host, several paths) is a proxy that strips the mount path and keeps the Host, so
// every seat on that host is asked as "/identity". The seat signs the path the asker names. That gives a liar nothing: the proof is checked
// by the one who asked, against the URL it asked itself, so a seat's proof for a path it does not sit at is only ever made for an asker
// who lied to itself. A relay on another host (liar.test/a passing the ask on to a seat by the seat's own name) gets the seat's host
// signed, never its own, so its paths prove nothing; only a seat reachable on a raw address takes the relay's Host (the limit above).
export const IDENTITY_AT_TAG = 'ARENA/v1/IdentityAt';
export const IDENTITY_AT_SKEW_S = 300;
export const IDENTITY_URL_MAX = 2048;

/** The URL as both sides sign it ("<scheme>://<host><path>", see above), or '' for something that is not an http(s)/ws(s) URL. */
export function identityUrlKey(url) {
  let u; try { u = new URL(String(url ?? '').trim()); } catch { return ''; }
  const scheme = { 'http:': 'http', 'https:': 'https', 'ws:': 'http', 'wss:': 'https' }[u.protocol];
  if (!scheme || !u.host || u.username || u.password) return '';
  // a ws URL keeps its port as given: new URL drops only the default port of its own scheme, which is the same as http's / https's
  const host = identityHostKey(u.host);
  const path = u.pathname.replace(/\/+$/, '');
  const key = `${scheme}://${host}${path}`;
  return utf8Encode(key).length <= IDENTITY_URL_MAX ? key : '';
}

/** The digest a seat signs for an ask at `url` with `nonce` (32 bytes) at `time` (whole seconds). Throws on a bad nonce, URL or time. */
export function identityAtDigest(nonce, url, time) {
  if (!(nonce instanceof Uint8Array) || nonce.length !== 32) throw new Error('an identity proof is over a 32-byte nonce');
  const key = identityUrlKey(url);
  if (!key) throw new Error('an identity proof names an http(s) URL');
  if (!Number.isSafeInteger(time) || time < 0) throw new Error('an identity proof names a time in whole seconds');
  const u = utf8Encode(key);
  const msg = new Uint8Array(32 + u.length + 8);
  msg.set(nonce, 0); msg.set(u, 32);
  new DataView(msg.buffer).setBigUint64(32 + u.length, BigInt(time), false);
  return taggedHash(IDENTITY_AT_TAG, msg);
}

/**
 * The asker's check of a GET /identity?nonce=&url= answer `answer` (parsed JSON): the node key (64 hex, lower case) it proves at `url` for
 * `nonce` (the 32 bytes the asker sent), or null. `verify(sig, msg, key)`: BIP-340 (the page's, so this module stays free of a curve).
 * `nowS`: the asker's clock in seconds. Null where the answer names another URL, is for another nonce, is more than IDENTITY_AT_SKEW_S off,
 * or its signature does not hold.
 */
export function verifyIdentityAt(answer, { nonce, url, nowS = Math.floor(Date.now() / 1000), verify } = {}) {
  try {
    if (typeof verify !== 'function' || !answer || typeof answer !== 'object') return null;
    if (!(nonce instanceof Uint8Array) || nonce.length !== 32) return null;
    const want = identityUrlKey(url);
    if (!want || typeof answer.url !== 'string' || identityUrlKey(answer.url) !== want) return null;
    if (typeof answer.nonce === 'string' && answer.nonce.toLowerCase() !== toHex(nonce)) return null;
    const key = typeof answer.node === 'string' ? answer.node.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(key) || !/^[0-9a-f]{128}$/i.test(String(answer.urlSig))) return null;
    const t = answer.time;
    if (!Number.isSafeInteger(t) || t < 0 || Math.abs(t - nowS) > IDENTITY_AT_SKEW_S) return null;
    return verify(fromHex(String(answer.urlSig).toLowerCase()), identityAtDigest(nonce, want, t), fromHex(key)) === true ? key : null;
  } catch { return null; }
}
