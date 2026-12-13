// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A NODE FOUND WHEN IT CHECKED ANOTHER'S PAGE (kanban #3930 step 5, #3997; spec §24C.2, §24C.5). Every node checks every other census
// node's frontend bundle (and the main place of the login page) against the signed PAGE-SHA256SUMS and signs what it found:
//
//   PAGE_CHECK, type 0x58 (236 bytes):
//     type | version u16 | subject (32) | checker node (32) | bundle id (32) |
//     result u8 (0 match, 1 mismatch, 2 no answer, 3 release not signed by a publisher the checker trusts) |
//     path hash (32) | body hash seen (32) | at_ms u64 | sig (64, BIP-340 by the checker, tag "ARENA/v1/PageCheck")
//
// subject: a node key (x-only, 32), or - for a place of the login page (§24C.5) - SHA-256 of the place's address (UTF-8, as the pointer
// names it). path hash: SHA-256 of the bundle path (UTF-8) the result is about - the first file that failed, else the entry document;
// zero when no file was read (result 3, or no list at all). body hash seen: SHA-256 of the bytes that path answered (zero when none).
//
// pageStateOf: what a node list shows of one subject from the checks it verified (§24C.2 "What a node list shows"). Used by the seats
// (GET /page-states) and by the login page (#3999), so both say the same.
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';

export const TYPE_PAGE_CHECK = 0x58;
export const PAGE_CHECK_VERSION = 1;
export const PAGE_CHECK_TAG = 'ARENA/v1/PageCheck';
export const PAGE_CHECK_BYTES = 1 + 2 + 32 + 32 + 32 + 1 + 32 + 32 + 8 + 64;
export const RESULT = Object.freeze({ MATCH: 0, MISMATCH: 1, NO_ANSWER: 2, UNTRUSTED: 3 });
export const RESULT_NAME = Object.freeze(['match', 'mismatch', 'no answer', 'release not signed by a trusted publisher']);
export const ZERO32 = new Uint8Array(32);

const enc = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(String(s).match(/../g) || [], (x) => parseInt(x, 16));
const need = (b, n, what) => {
  const v = typeof b === 'string' ? unhex(b) : b;
  if (!(v instanceof Uint8Array) || v.length !== n) throw new Error(`${what}: ${n} bytes`);
  return v;
};

/** SHA-256 of a bundle path (UTF-8): the PAGE_CHECK's path hash. */
export const pathHashOf = (path) => sha256(enc.encode(String(path)));
/** The subject field of a check of a login page place (§24C.5): SHA-256 of its address as the pointer names it. */
export const placeSubjectOf = (address) => sha256(enc.encode(String(address)));

/** The signed check. `secret`: the checker node's 32-byte BIP-340 secret. */
export function encodePageCheck({ version = PAGE_CHECK_VERSION, subject, checker, bundle, result, pathHash = ZERO32, bodyHash = ZERO32, atMs }, secret) {
  if (![0, 1, 2, 3].includes(result)) throw new Error('result is 0 match, 1 mismatch, 2 no answer or 3 untrusted release');
  if (!Number.isSafeInteger(atMs) || atMs < 0) throw new Error('at_ms is whole milliseconds');
  const body = new Uint8Array(PAGE_CHECK_BYTES - 64);
  const dv = new DataView(body.buffer);
  body[0] = TYPE_PAGE_CHECK; dv.setUint16(1, version);
  body.set(need(subject, 32, 'subject'), 3); body.set(need(checker, 32, 'checker'), 35); body.set(need(bundle, 32, 'bundle'), 67);
  body[99] = result; body.set(need(pathHash, 32, 'path hash'), 100); body.set(need(bodyHash, 32, 'body hash'), 132);
  dv.setBigUint64(164, BigInt(atMs));
  const sig = schnorr.sign(taggedHash(PAGE_CHECK_TAG, body), secret);
  const out = new Uint8Array(PAGE_CHECK_BYTES);
  out.set(body); out.set(sig, body.length);
  return out;
}

/** The check read: its fields as hex, `valid` whether the checker's signature stands. Throws on a wrong shape. */
export function decodePageCheck(bytes) {
  const b = typeof bytes === 'string' ? unhex(bytes) : bytes;
  if (!(b instanceof Uint8Array) || b.length !== PAGE_CHECK_BYTES) throw new Error(`a PAGE_CHECK is ${PAGE_CHECK_BYTES} bytes`);
  if (b[0] !== TYPE_PAGE_CHECK) throw new Error('not a PAGE_CHECK');
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  const c = { version: dv.getUint16(1), subject: hex(b.subarray(3, 35)), checker: hex(b.subarray(35, 67)), bundle: hex(b.subarray(67, 99)),
    result: b[99], pathHash: hex(b.subarray(100, 132)), bodyHash: hex(b.subarray(132, 164)), atMs: Number(dv.getBigUint64(164)), hex: hex(b) };
  if (c.result > 3) throw new Error('a PAGE_CHECK result is 0..3');
  if (!Number.isSafeInteger(c.atMs)) throw new Error('at_ms out of range');
  let valid = false;
  try { valid = schnorr.verify(b.subarray(PAGE_CHECK_BYTES - 64), taggedHash(PAGE_CHECK_TAG, b.subarray(0, PAGE_CHECK_BYTES - 64)), b.subarray(35, 67)); } catch { valid = false; }
  c.valid = valid;
  return c;
}

export const DAY_MS = 24 * 3600e3;
export const HISTORY_MS = 30 * DAY_MS;
export const STATE = Object.freeze({ MATCHES: 'matches', MISMATCH: 'mismatch', NOT_CHECKED: 'not checked yet', NO_ANSWER: 'no answer', FOREIGN: 'foreign publisher', OUTDATED: 'outdated' });

/**
 * What a node list shows of one subject (§24C.2), from `checks` (decoded, valid, all about this subject). `operatorOf(checker hex)` names
 * the checker's operator_id ('' or null: the checker counts as its own operator). `proven(check)`: a mismatch whose subject's own signed
 * serving header covers the wrong body. `newestBundle` (optional, places only, §24C.5): the bundle of the newest signed pointer - a place
 * that matches another (older) bundle is "outdated", not "mismatch". `selfOf` (optional): the subject's own key, its checks of itself
 * never count.
 *   matches   - at least 3 checkers of at least 2 operators reported a match in the last 24 h and nobody a mismatch since the last one;
 *   mismatch  - at once on a proven mismatch, or 3 checkers of 2 operators reported a mismatch in the last 24 h; back to "matches" only
 *               after 24 h of matches from 3 checkers with no new mismatch;
 *   no answer / foreign publisher / not checked yet otherwise.
 * -> { state, since, checkers, operators, mismatches (the last 30 days, newest first), bundle, version? }
 */
export function pageStateOf(checks, { nowMs, operatorOf = () => null, proven = () => false, newestBundle = null, newestSinceMs = null, selfOf = null } = {}) {
  const live = (checks || []).filter((c) => c && c.valid !== false && c.checker !== selfOf && c.atMs <= nowMs + 10 * 60e3 && nowMs - c.atMs <= HISTORY_MS);
  const opOf = (k) => { const o = operatorOf(k); return o ? `op:${o}` : `node:${k}`; };
  const day = live.filter((c) => nowMs - c.atMs <= DAY_MS);
  const quorum = (list) => { const ck = new Set(list.map((c) => c.checker)); const ops = new Set([...ck].map(opOf)); return { ok: ck.size >= 3 && ops.size >= 2, checkers: ck.size, operators: ops.size }; };
  const mismatches = live.filter((c) => c.result === RESULT.MISMATCH).sort((a, b) => b.atMs - a.atMs);
  const lastMismatch = mismatches[0] || null;
  const provenOne = mismatches.find((c) => { try { return proven(c) === true; } catch { return false; } }) || null;
  const out = (state, extra = {}) => ({ state, mismatches: mismatches.map((c) => ({ checker: c.checker, atMs: c.atMs, pathHash: c.pathHash, bodyHash: c.bodyHash, bundle: c.bundle })), ...extra });
  const dayMis = day.filter((c) => c.result === RESULT.MISMATCH);
  const misQ = quorum(dayMis);
  // a proven or a quorum mismatch: listed apart until 24 h of matches from 3 checkers (2 operators) followed the last mismatch
  if (provenOne || misQ.ok) {
    // kanban #4802: the heal clock starts at the newest mismatch that put the subject apart - the newest proven one, or the newest one
    // that closes a quorum (3 checkers of 2 operators within 24 h) - never at a lone unproven mismatch of one checker, which would keep
    // a repaired node apart for the whole history (it still blocks "matches" below, #3997)
    const quorumMis = mismatches.find((m, i) => { let j = i; while (j < mismatches.length && m.atMs - mismatches[j].atMs <= DAY_MS) j++; return quorum(mismatches.slice(i, j)).ok; }) || null;
    const since = Math.max(provenOne ? provenOne.atMs : -Infinity, quorumMis ? quorumMis.atMs : -Infinity);
    const after = live.filter((c) => c.result === RESULT.MATCH && c.atMs > since);
    const healed = nowMs - since >= DAY_MS && quorum(after).ok;
    if (!healed) return out(STATE.MISMATCH, { since, proven: !!provenOne, checkers: misQ.checkers, operators: misQ.operators });
  }
  const dayMatch = day.filter((c) => c.result === RESULT.MATCH && (!lastMismatch || c.atMs > lastMismatch.atMs));
  if (newestBundle) {
    const cur = dayMatch.filter((c) => c.bundle === newestBundle);
    const q = quorum(cur);
    if (q.ok) return out(STATE.MATCHES, { bundle: newestBundle, checkers: q.checkers, operators: q.operators });
    // ruling 12711 Q5: "outdated" only for checks made more than 24 h after the newest pointer was first held at the seats (`newestSinceMs`);
    // before that the place serves the older release, and "matches release <older>" is what is true
    const olderAll = dayMatch.filter((c) => c.bundle !== newestBundle);
    const late = olderAll.filter((c) => newestSinceMs === null || c.atMs - newestSinceMs > DAY_MS);
    const older = quorum(late);
    if (older.ok) return out(STATE.OUTDATED, { bundle: late[0].bundle, checkers: older.checkers, operators: older.operators });
    const early = quorum(olderAll);
    if (early.ok) return out(STATE.MATCHES, { bundle: olderAll[0].bundle, older: true, checkers: early.checkers, operators: early.operators });
  } else {
    // the bundle most checkers saw matching (a node that changed release in the day is judged on its newest)
    const byBundle = new Map();
    for (const c of dayMatch.sort((a, b) => b.atMs - a.atMs)) { if (!byBundle.has(c.bundle)) byBundle.set(c.bundle, []); byBundle.get(c.bundle).push(c); }
    for (const [bundle, list] of byBundle) {
      const q = quorum(list);
      if (q.ok) return out(STATE.MATCHES, { bundle, checkers: q.checkers, operators: q.operators });
    }
  }
  if (!day.length) return out(live.length ? STATE.NO_ANSWER : STATE.NOT_CHECKED);
  const n = (r) => day.filter((c) => c.result === r).length;
  if (n(RESULT.UNTRUSTED) > 0 && n(RESULT.UNTRUSTED) >= n(RESULT.NO_ANSWER) && n(RESULT.UNTRUSTED) >= n(RESULT.MATCH)) return out(STATE.FOREIGN);
  if (n(RESULT.NO_ANSWER) > 0 && n(RESULT.NO_ANSWER) >= n(RESULT.MATCH)) return out(STATE.NO_ANSWER);
  return out(STATE.NOT_CHECKED, { checkers: quorum(dayMatch).checkers });
}

/** The line a node list shows for a state (§24C.2, §24C.5). `release`: { version, publisherName, publisherId } when known. */
export function pageStateLine(s, { release = null, place = null } = {}) {
  const who = release ? release.publisherName || String(release.publisherId || '').slice(0, 16) : '';
  const rel = release && who ? (release.version ? `release ${release.version} of ${who}` : `the release of ${who}`) : 'its release';
  if (place) {
    if (s.state === STATE.MISMATCH) return `the login page at ${place} does not match ${rel}`;
    if (s.state === STATE.OUTDATED) return `the login page at ${place} serves an older release than ${rel}`;
    if (s.state === STATE.MATCHES) return `the login page at ${place} matches ${rel}`;
    return `the login page at ${place}: ${s.state}`;
  }
  if (s.state === STATE.MATCHES) return `page matches ${rel}`;
  if (s.state === STATE.MISMATCH) return 'page does not match its release';
  if (s.state === STATE.FOREIGN) return 'release of a publisher not in your list';
  return s.state;
}
