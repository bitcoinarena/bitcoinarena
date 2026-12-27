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
import { Writer, Reader } from './encode.js';
import { payoutDustSats } from './served-file-payout.js';
import { TYPE_SERVED_FILE_PROOF, PROTOCOL_VERSION, speaksVersion, POCKET_VERSION } from './constants.js';

export const SERVED_FILE_HEADER = 'x-arena-served-file';
export const SERVED_FILE_TAG = 'ARENA/v1/ServedFile';
/** The login page and the guard take a signed time at most this far from their own clock (ruling 14786 point 2). */
export const SERVED_FILE_SKEW_MS = 5 * 60 * 1000;
export const NO_RELEASE = new Uint8Array(32);
const MOST_TEXT = 1024;

const sfIs32 = (b) => b instanceof Uint8Array && b.length === 32;
const sfUtf8 = (s) => new TextEncoder().encode(String(s));

/** The origin as it is signed: scheme://host[:port], lower case, no path. Throws on anything else. */
export function servedOrigin(origin) {
  const u = new URL(String(origin));
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) throw new Error('a served origin is http(s)://host[:port]');
  return u.origin.toLowerCase();
}

/** The digest the node signs. */
export function servedFileDigest({ origin, path, bodyHash, releaseId, timeMs }) {
  const o = sfUtf8(origin), p = sfUtf8(path);
  if (!o.length || o.length > MOST_TEXT || !p.length || p.length > MOST_TEXT || !String(path).startsWith('/')) throw new Error('a served file names an origin and an absolute path of at most 1024 bytes each');
  if (!sfIs32(bodyHash) || !sfIs32(releaseId)) throw new Error('a served file names a 32-byte body hash and a 32-byte release id');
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
  if (!sfIs32(nodeKey)) throw new Error('a served file is signed by a 32-byte node key');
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



// ======================================================================================================================================
// SERVED_FOREIGN_FILE (§5A.3, kanban #4894, spec ruling 14786 points 3-4, PENALTY, VERSION). Objective, anyone may submit.
//
// THE OFFENCE IS PROVEN BY THE SIGNED TUPLE ALONE (point 3): the tuple stands under the node's key, and
//   (a) the release id is not a release signed by the publisher's 2-of-3 set, or
//   (b) the path is not in that release's list, or
//   (c) that release's list holds another sha256 for the path.
// A file of an older signed release is no offence (a node mid-roll): only the release the tuple NAMES is read. Nothing else is needed - no
// body, no player data. The release's public files (SHA256SUMS, its signatures, PAGE-SHA256SUMS) may travel with the proof; a checker takes
// them only when they hash to the release id and its own publisher list holds their signatures - a submitter cannot make a release "unsigned"
// by leaving signatures out. A release id no checker can resolve is UNDECIDED (not slashed): the one release id that is unsigned by
// construction is 32 zero bytes (a node with no SHA256SUMS).
//
// THE EVIDENCE WINDOW (point 4): submittable while the node's bond is held, and in any case for 30 days after the signed time.
// PENALTY (owner decision 2026-12-14, spec 14810, replacing 14786's split): the WHOLE bond; it first pays back every affected player their
// stake - their live pocket tickets at that node (#4895) less what reached their round's lock - and NO ONE is rewarded, the reporter
// included; the rest goes to the reserves, spent only by a passed §27A.7 ballot proposal (slashPayoutDue below). The node key is barred
// from the census. VERSION: the slash is a rule of protocol 42 (POCKET_VERSION, kanban #4895, owner 2026-12-16: the pocket and its slash ship
// in protocol 42 with #5109, never on 40/41 rounds already made); before 42 in force an offence is recorded and named, as today.
// Reporting is automatic and carries no payout target.
//
//   proof  TYPE_SERVED_FILE_PROOF u8, version u16, node 32, bond txid 32, bond vout u32, origin str, path str, body hash 32, release id 32,
//          time ms u64, sig 64, sums (u32 len + bytes), sigs (u32 len + bytes), page hashes (u32 len + bytes)
export const SERVED_FOREIGN_FILE = 'SERVED_FOREIGN_FILE';
export const SERVED_FILE_WINDOW_MS = 30 * 24 * 3600 * 1000;
/** The version from which a proven offence slashes (ruling 14786 VERSION); below it the offence is recorded, not slashed. */
export const SERVED_FILE_SLASH_VERSION = POCKET_VERSION;
const MOST_RELEASE_FILE = 1048576;

const enc8 = (s) => new TextEncoder().encode(String(s ?? ''));
const varOut = (w, b) => { w.u32(b.length); if (b.length) w.bytes(b, b.length); };

export const isServedFileProof = (bytes) => bytes instanceof Uint8Array && bytes.length > 3 && bytes[0] === TYPE_SERVED_FILE_PROOF;

export function encodeServedFileProof(p) {
  const w = new Writer();
  w.u8(TYPE_SERVED_FILE_PROOF); w.u16(PROTOCOL_VERSION);
  w.bytes32(p.nodePubkey); w.bytes32(p.bondTxid); w.u32(p.bondVout);
  w.str(p.origin); w.str(p.path);
  w.bytes32(p.bodyHash); w.bytes32(p.releaseId); w.u64(BigInt(p.timeMs)); w.bytes(p.signature, 64);
  varOut(w, p.sums || new Uint8Array(0)); varOut(w, p.sigs || new Uint8Array(0)); varOut(w, p.pageHashes || new Uint8Array(0));
  return w.finish();
}
export function decodeServedFileProof(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_SERVED_FILE_PROOF) throw new Error('not a SERVED_FOREIGN_FILE proof');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const p = { nodePubkey: r.bytes32(), bondTxid: r.bytes32(), bondVout: r.u32(), origin: r.str(), path: r.str(), bodyHash: r.bytes32(), releaseId: r.bytes32(),
    timeMs: Number(r.u64()), signature: r.bytes(64) };
  const big = () => { const n = r.u32(); if (n > MOST_RELEASE_FILE) throw new Error('a release file in a proof is at most 1 MiB'); return r.bytes(n); };
  p.sums = big(); p.sigs = big(); p.pageHashes = big();
  r.end();
  if (!Number.isSafeInteger(p.timeMs)) throw new Error('a served file\'s time is whole unix milliseconds');
  return p;
}

/**
 * THE PROOF FROM WHAT A PLAYER KEPT: the tuple (served-file stands' `tuple`: hex/strings), the accused's bond as the census names it and the
 * release files it holds (text or bytes; any may be missing). No payout target: reporting earns nothing (owner decision 2026-12-14).
 */
export function servedFileProofOf({ tuple, bondTxid, bondVout, sums = null, sigs = null, pageHashes = null }) {
  const b = (x) => (x == null ? new Uint8Array(0) : x instanceof Uint8Array ? x : enc8(x));
  const h = (x, n) => { const v = typeof x === 'string' ? fromHex(x) : x; if (!(v instanceof Uint8Array) || v.length !== n) throw new Error(`a tuple field of ${n} bytes is missing`); return v; };
  return encodeServedFileProof({ nodePubkey: h(tuple.node, 32), bondTxid, bondVout, origin: String(tuple.origin), path: String(tuple.path), bodyHash: h(tuple.bodyHash, 32),
    releaseId: h(tuple.releaseId, 32), timeMs: Number(tuple.timeMs), signature: h(tuple.sig, 64), sums: b(sums), sigs: b(sigs), pageHashes: b(pageHashes) });
}

/** PAGE-SHA256SUMS (arena-page-hashes/1) bytes -> Map path -> { sha256, size }; throws on anything else. */
export function readPageList(bytes) {
  const lines = new TextDecoder().decode(bytes).split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== 'arena-page-hashes/1') throw new Error('not a PAGE-SHA256SUMS');
  const files = new Map();
  for (const l of lines.slice(1)) {
    if (/^(csp|csp-legacy|entry) /.test(l)) continue;
    const m = /^([0-9a-f]{64}) {2}(\d+) {2}(.+)$/.exec(l);
    if (!m) throw new Error('not a PAGE-SHA256SUMS line');
    files.set(m[3], { sha256: m[1], size: Number(m[2]) });
  }
  return files;
}
/** The line SHA256SUMS holds for `name`, or null. */
export function sumsLineOf(sums, name) {
  for (const l of new TextDecoder().decode(sums).split('\n')) { const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l.replace(/\r$/, '')); if (m && m[2] === name) return m[1]; }
  return null;
}
/** The file a served path names in a release's list: "/site/<file>" or "/app/<bundle>/<file>" (that release's bundle) -> "<file>"; else null. */
export function listPathOf(path, bundle) {
  const p = String(path);
  if (p.startsWith('/site/')) return p.slice('/site/'.length) || 'index.html';
  const m = /^\/app\/([0-9a-f]{64})\/(.+)$/.exec(p);
  return m && m[1] === bundle ? m[2] : null;
}

/**
 * THE RELEASE THE TUPLE NAMES, as a checker holds it: { signed: true, sums, pageHashes } | { signed: false, why } (unsigned by construction)
 * | null (this checker cannot say). `attached` the proof's release files; `isSigned({ sums, sigs })` the checker's own publisher check (2 of 3);
 * `known(releaseIdHex)` -> { sums, pageHashes } of a release this checker verified itself, or null. `sha256(bytes)` -> 32 bytes.
 */
export function releaseOfTuple({ releaseId, attached = null, isSigned, known = () => null, sha256 }) {
  const id = toHex(releaseId);
  if (id === toHex(NO_RELEASE)) return { signed: false, why: 'the node signed under no release (32 zero bytes): no signed release holds that file' };
  const a = attached && attached.sums && attached.sums.length ? attached : null;
  if (a && toHex(sha256(a.sums)) === id) {
    let ok = false; try { ok = isSigned({ sums: a.sums, sigs: a.sigs }) === true; } catch { ok = false; }
    if (ok && a.pageHashes && a.pageHashes.length) return { signed: true, sums: a.sums, pageHashes: a.pageHashes };
  }
  const k = known(id);
  if (k && k.sums && toHex(sha256(k.sums)) === id) return { signed: true, sums: k.sums, pageHashes: k.pageHashes };
  return null;
}

/**
 * IS THIS TUPLE THE OFFENCE? Mechanical: one signature and comparisons. `proof` decoded; `release` releaseOfTuple's answer; `verify` BIP-340;
 * `sha256`. -> { offence: true, why } | { offence: false, why } | { offence: undefined, why } (the release cannot be resolved here).
 */
export function servedFileOffence({ proof, release, verify, sha256 }) {
  if (!proof) return { offence: false, why: 'no proof' };
  if (typeof verify !== 'function') return { offence: false, why: 'checking a served-file signature needs a verifier, and none was injected' };
  let good = false, o = null;
  try { o = servedOrigin(proof.origin); good = o === proof.origin && verify(proof.signature, servedFileDigest({ origin: o, path: proof.path, bodyHash: proof.bodyHash, releaseId: proof.releaseId, timeMs: proof.timeMs }), proof.nodePubkey) === true; } catch { good = false; }
  if (!good) return { offence: false, why: 'the signature is not the accused node\'s over that tuple' };
  if (release === null || release === undefined) return { offence: undefined, why: 'this checker knows no signed release with that id, and none travels with the proof: undecided' };
  if (!release.signed) return { offence: true, why: release.why || 'the release the node named is not one the publisher\'s set signed' };
  let files, bundle;
  try { bundle = toHex(sha256(release.pageHashes)); files = readPageList(release.pageHashes); } catch (e) { return { offence: undefined, why: `that release's page list does not read: ${e.message}` }; }
  if (sumsLineOf(release.sums, 'PAGE-SHA256SUMS') !== bundle) return { offence: undefined, why: 'that release\'s page list is not a line of its signed sums' };
  const at = listPathOf(proof.path, bundle);
  const line = at === null ? null : files.get(at);
  if (!line) return { offence: true, why: `the node signed ${proof.path} under release ${toHex(proof.releaseId).slice(0, 16)}, whose list holds no such file` };
  if (line.sha256 !== toHex(proof.bodyHash)) return { offence: true, why: `the node signed ${proof.path} as ${toHex(proof.bodyHash).slice(0, 16)}…, and its release lists ${line.sha256.slice(0, 16)}…` };
  return { offence: false, why: 'the file is the one the release the node named lists: no offence (an older signed release is none either)' };
}

/** THE WINDOW (point 4): { ok, why }. `bondHeld` whether the accused's bond is held now; a signed time ahead of `nowMs` by more than the skew is no tuple. */
export function servedFileInWindow({ timeMs, nowMs, bondHeld }) {
  if (timeMs > nowMs + SERVED_FILE_SKEW_MS) return { ok: false, why: 'the signed time is ahead of this clock' };
  if (bondHeld) return { ok: true, why: 'the node\'s bond is held' };
  if (nowMs - timeMs <= SERVED_FILE_WINDOW_MS) return { ok: true, why: 'within 30 days of the signed time' };
  return { ok: false, why: 'more than 30 days after the signed time, and the node\'s bond is no longer held' };
}

/** Whether a proven offence slashes under the version in force (point VERSION): { slash, why }. */
export function servedFileSlashes(versionInForce) {
  return Number(versionInForce) >= SERVED_FILE_SLASH_VERSION ? { slash: true, why: `version ${versionInForce} in force: the whole bond is slashed` }
    : { slash: false, why: `version ${versionInForce ?? 'none'} in force, below ${SERVED_FILE_SLASH_VERSION}: the offence is recorded and named, not slashed` };
}

// ---- THE CLAIMS (spec 14810 points 2-5): affected players are proven by pocket tickets (#4895) ----
// A ticket (already verified by the caller against its threshold of seat signatures): { id (hex), hoster (hex), round (hex), amountMsat (BigInt),
// issuedMs (the signed issue time), expiryMs, player (hex, x-only: THE CLAIM KEY, ruling 16257/16263 on #5092 - the ticket's signed claimKey
// field is not read here) }. It counts if its hoster is the slashed node and it was live at the
// offence time T (issued by T, expiring after it - slashOffenceT, spec ruling #5226 comment 15743). A claim: { ticket, payTo (hex script), sig (hex) } - the claim key's BIP-340 signature over
// taggedHash("ARENA/v1/SlashClaim", slash id || u16 len || pay_to). The claimable stake is the ticket's amount less what that player's verified
// lock in the ticket's round holds (`lockedMsat(ticket)`); one claim per ticket. The window: 30 days from the slash's confirmation - the median
// time of the block holding the first SLASH marker (slashWindowFromMs), chain data every seat reads alike.
export const SLASH_CLAIM_TAG = 'ARENA/v1/SlashClaim';
export const SLASH_CLAIM_WINDOW_MS = 30 * 24 * 3600 * 1000;
export function slashClaimDigest({ slashId, payTo }) {
  const id = typeof slashId === 'string' ? fromHex(slashId) : slashId, s = typeof payTo === 'string' ? fromHex(payTo) : payTo;
  if (!sfIs32(id) || !(s instanceof Uint8Array) || s.length < 2 || s.length > 80) throw new Error('a slash claim names a 32-byte slash id and a payout script');
  const m = new Uint8Array(32 + 2 + s.length); m.set(id, 0); new DataView(m.buffer).setUint16(32, s.length); m.set(s, 34);
  return taggedHash(SLASH_CLAIM_TAG, m);
}
/**
 * T, THE OFFENCE TIME FOR CLAIMS (spec ruling #5226 comment 15743 point 2): the node's signed time in the offence tuple (`slash.offenceMs`), never
 * later than the median time of the block holding the first valid SLASH marker (`slash.markerMs`, when the seat read it). A number, or null.
 */
export function slashOffenceT(slash) {
  const o = Number(slash && slash.offenceMs);
  if (!Number.isFinite(o)) return null;
  const m = slash && slash.markerMs != null ? Number(slash.markerMs) : NaN;
  return Number.isFinite(m) ? Math.min(o, m) : o;
}
/**
 * WHERE THE CLAIMS WINDOW STARTS (cross-family review finding 3, kanban #5247): the slash's confirmation as the CHAIN dates it - the median time of
 * the block holding the first valid SLASH marker (`slash.markerMs`, the block time ruling #5226 comment 15743 already takes for T) - never the
 * moment a seat happened to see it, so two seats that saw the confirmation seconds apart end the window at the same time. A seat that reads
 * block times waits for that time before it judges a payout (server.js); `slash.confirmedMs` (the seat's own sighting) only stands in where no
 * block time can be read at all.
 */
export function slashWindowFromMs(slash) {
  const m = slash && slash.markerMs != null ? Number(slash.markerMs) : NaN;
  if (Number.isFinite(m)) return m;
  const c = Number(slash && slash.confirmedMs);
  return Number.isFinite(c) ? c : null;
}
/**
 * ONE AGREED CLAIM TIME (review of #5226 finding 6, kanban #5247): the census seat that first takes a claim stamps it with its own time and signs
 * (slash id, ticket id, time) with its node key; the stamp travels with the relayed claim. A seat keeps, per claim, the EARLIEST time a census seat
 * other than the slashed node stamped (never a player's number), so once the claims have gone round every seat orders them alike.
 */
export const SLASH_CLAIM_TIME_TAG = 'ARENA/v1/SlashClaimTime';
export function slashClaimTimeDigest({ slashId, ticketId, atMs }) {
  const id = typeof slashId === 'string' ? fromHex(slashId) : slashId, t = typeof ticketId === 'string' ? fromHex(ticketId) : ticketId;
  if (!sfIs32(id) || !sfIs32(t) || !Number.isSafeInteger(atMs) || atMs < 0) throw new Error('a claim time names a 32-byte slash id, a 32-byte ticket id and a time');
  const m = new Uint8Array(72); m.set(id, 0); m.set(t, 32); new DataView(m.buffer).setBigUint64(64, BigInt(atMs));
  return taggedHash(SLASH_CLAIM_TIME_TAG, m);
}
/**
 * A CENSUS KEY HOLDER'S WORD THAT A CLAIM IS REAL (kanban #6149, spec ruling 20636): it judged the ticket, its seats and the player's signature itself.
 * It says nothing of what was locked, so a statement that grows leaves it standing.
 */
export const SLASH_CLAIM_WORD_TAG = 'ARENA/v1/SlashClaimWord';
export function slashClaimWordDigest({ slashId, ticketId }) {
  const id = fromHex(slashId), t = fromHex(ticketId);
  if (!sfIs32(id) || !sfIs32(t)) throw new Error('a claim word names a 32-byte slash id and a 32-byte ticket id');
  const m = new Uint8Array(64); m.set(id, 0); m.set(t, 32);
  return taggedHash(SLASH_CLAIM_WORD_TAG, m);
}
/**
 * A HOLDER'S ATTESTATION OF WHAT WAS LOCKED (spec ruling 20636): it read the statement of the round's seats itself. It names that one statement by
 * `statement`, the hash its seats signed (pocket.js pocketLockedDigest), and the amount it carries, for a holder that cannot read it.
 */
export const SLASH_CLAIM_LOCKED_TAG = 'ARENA/v1/SlashClaimLocked';
export function slashClaimLockedDigest({ slashId, ticketId, statement, lockedMsat }) {
  const id = fromHex(slashId), t = fromHex(ticketId), st = fromHex(statement);
  if (!sfIs32(id) || !sfIs32(t) || !sfIs32(st)) throw new Error('an attestation names a 32-byte slash id, a 32-byte ticket id and a 32-byte statement hash');
  const m = new Uint8Array(104); m.set(id, 0); m.set(t, 32); m.set(st, 64); new DataView(m.buffer).setBigUint64(96, BigInt(lockedMsat));
  return taggedHash(SLASH_CLAIM_LOCKED_TAG, m);
}
/**
 * ONE RULE BETWEEN TWO CLAIMS FOR ONE TICKET (kanban #6149): the one with the earlier stamped time is kept, and of two stamped at the same time the
 * one with the lower payTo. Below 0: `a` beats `b`.
 */
export const slashClaimOrder = (a, b) => (Number(a.atMs) - Number(b.atMs)) || (a.payTo < b.payTo ? -1 : a.payTo > b.payTo ? 1 : 0);
/** Was a ticket live at a slash's offence, so that the slash owes it? By what the ticket and the chain say alone. */
export function ticketLiveAt(ticket, slash) {
  const at = slashOffenceT(slash);
  return at !== null && Number(ticket.issuedMs) > 0 && Number(ticket.issuedMs) <= at && Number(ticket.expiryMs) > at;
}
/** One claim judged: { ok, stakeMsat, why }. */
export function slashClaimStands({ claim, slash, lockedMsat = () => 0n, verify }) {
  const t = claim && claim.ticket;
  if (!t) return { ok: false, why: 'no pocket ticket' };
  if (String(t.hoster).toLowerCase() !== String(slash.node).toLowerCase()) return { ok: false, why: 'that ticket\'s hoster is not the slashed node' };
  // THE TIER LIMIT (spec 14814, kept by ruling #5226 point 1): only a ticket live at the offence time counts - so what can be claimed is at most
  // one bond's worth of tickets at that moment, never several bonds collected over 30 days. Spec ruling #5226 comment 15743 (kanban #5247): the
  // ticket signs its ISSUE TIME (the signing seats' time), and it counts only if issue <= T and expiry > T, where T is the node's signed offence
  // time but never later than the median time of the block holding the first valid SLASH marker (slashOffenceT) - backdating the offence only
  // shrinks the set, dating it forward cannot pass the marker. Every input is shared: the signed ticket, the signed tuple, the chain.
  const at = slashOffenceT(slash), issued = t.issuedMs;
  if (at === null) return { ok: false, why: 'the slash names no offence time' };
  if (issued == null || !(Number(issued) > 0)) return { ok: false, why: 'that ticket names no issue time (a protocol 42 ticket signs one)' };
  if (!ticketLiveAt(t, slash)) return { ok: false, why: 'that ticket was not live at the offence time (issued after it, or expired by then)' };
  const from = slashWindowFromMs(slash);
  if (from === null) return { ok: false, why: 'the slash names no confirmation time' };
  // kanban #5392: the payTo becomes an output of the escrow spend; one bitcoind does not relay would stop every holder's spend
  if (payoutDustSats(String(claim.payTo)) === null) return { ok: false, why: 'payTo is no standard output script (P2PKH, P2SH, P2WPKH, P2WSH, P2TR)' };
  if (Number(claim.atMs) > from + SLASH_CLAIM_WINDOW_MS) return { ok: false, why: 'the claims window (30 days from the slash\'s confirmation) has ended' };
  let good = false;
  // THE CLAIM KEY IS THE TICKET'S PLAYER KEY (ruling 16257 on #5092, case 1; 16263): it is made and kept in the login page's wallet frame and never
  // reaches the hoster's page; no other key beside the signed ticket's player names who is paid (the ticket's claimKey field is not read)
  if (!/^[0-9a-f]{64}$/i.test(String(t.player || ''))) return { ok: false, why: 'that ticket names no player key' };
  try { good = verify(fromHex(claim.sig), slashClaimDigest({ slashId: slash.id, payTo: claim.payTo }), fromHex(String(t.player))) === true; } catch { good = false; }
  if (!good) return { ok: false, why: 'the claim is not signed by that ticket\'s claim key' };
  const locked = BigInt(lockedMsat(t) || 0n), amount = BigInt(t.amountMsat);
  const stakeMsat = amount > locked ? amount - locked : 0n;
  return stakeMsat > 0n ? { ok: true, stakeMsat, why: null } : { ok: false, why: 'all of that ticket reached its round\'s lock: nothing was lost to the node' };
}
/**
 * THE CLAIMS THAT STAND (kanban #5080): one per ticket, one per claim key (= the ticket's player key, ruling 16257) per slash, each with its full
 * stake owed -> { ok: [{ ticket, payTo, owed, player, claimKey }], refused }. `taken` (slashPayoutDue): the ticket ids and keys earlier payouts
 * already paid - no other claim takes them again.
 */
export function validClaims({ slash, claims, lockedMsat = () => 0n, verify, taken = null }) {
  const seen = new Set(taken ? taken.tickets : []), keys = new Set(taken ? taken.claimKeys : []), players = new Set(taken ? taken.players : []), ok = [], refused = [];
  for (const c of claims || []) {
    const id = c && c.ticket && String(c.ticket.id);
    if (!id || seen.has(id)) { refused.push({ ticket: id || null, why: 'one claim per ticket' }); continue; }
    const st = slashClaimStands({ claim: c, slash, lockedMsat, verify });
    if (!st.ok) { refused.push({ ticket: id, why: st.why }); continue; }
    // ONE CLAIM PER CLAIM KEY AND PER ROUND KEY (spec ruling #5226 point 1 D): per slash, the first standing claim of a key is the one taken,
    // so tickets a slashed node opened on keys it holds weigh one entry's pocket per key at most (a seat signs a ticket for the round's amount only)
    const ck = String(c.ticket.player).toLowerCase(), pk = c.ticket.player ? String(c.ticket.player).toLowerCase() : null;
    if (keys.has(ck)) { refused.push({ ticket: id, why: 'one claim per claim key on a slash' }); continue; }
    if (pk && players.has(pk)) { refused.push({ ticket: id, why: 'one claim per round key on a slash' }); continue; }
    keys.add(ck); if (pk) players.add(pk);
    seen.add(id); ok.push({ ticket: id, payTo: String(c.payTo), owed: st.stakeMsat, player: c.ticket.player || null, claimKey: ck });
  }
  return { ok, refused };
}

// THE SLASH MARK (spec 14807 point 1, kept by 14810): the slash start that spends the bond carries in its OP_RETURN hint
//   'ARN' || 0x01 (SLASH) || offence code (1 byte; SERVED_FOREIGN_FILE = 0x01) || the barred node key (32, x-only)  = 37 bytes
// so every seat reads the bar off the chain alike (census.js barredByMarks): it bars only when input 0 spends a template-3 bond
// of the very key it names through that bond's slash leaf, a bond the census knows (kanban #7118) - a mark anywhere else is ignored.
export const SLASH_MARK_PREFIX = Object.freeze([0x41, 0x52, 0x4e, 0x01]);
export const SLASH_OFFENCE_CODE = Object.freeze({ SERVED_FOREIGN_FILE: 0x01 });
export const SLASH_MARK_BYTES = 37;
/** The census bar waits for the mark this deep (spec 14807: "confirmed (6 deep)"). */
export const SLASH_MARK_DEPTH = 6;
export function slashMark({ offence = SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE, key }) {
  const k = typeof key === 'string' ? fromHex(key) : key;
  if (!sfIs32(k)) throw new Error('a slash mark names a 32-byte node key');
  return Uint8Array.from([...SLASH_MARK_PREFIX, offence, ...k]);
}
/** A hint read as a slash mark: { offence, key } or null. */
export function readSlashMark(hint) {
  if (!(hint instanceof Uint8Array) || hint.length !== SLASH_MARK_BYTES) return null;
  for (let i = 0; i < 4; i++) if (hint[i] !== SLASH_MARK_PREFIX[i]) return null;
  return { offence: hint[4], key: hint.slice(5) };
}



// ---- WHEN THE STAKES ARE PAID: 'in-order' (spec ruling #5239 R3, protocol 42) ----
// Claims are paid IN CLAIM ORDER, EACH IN FULL, at once while the escrow covers them - a payout batch every SLASH_PAYOUT_BATCH_BLOCKS blocks
// (spec 14814 4'); a claim the escrow cannot cover in full waits, and so does every later one (no claim jumps the queue). At the window's end
// the claims still waiting share what is left PRO RATA (rounded down to the msat) - the overshoot, the one case of claims beyond the escrow left
// by the global ticket cap (pocket.js POCKET_HEARD_SEATS, ruling #5239 B: tickets two committees signed in the same moment) - and the rest goes
// to the reserves. The earlier options ('as-claimed', the owner's first; 'window-end', ruling #5226) are not taken and are gone (kanban #5080).
export const SLASH_PAYOUT_RULE = 'in-order';
/** A payout batch every this many blocks (spec 14814 4'): a payout's change escrow is spent once it is this deep (served-file-payout-run.js). */
export const SLASH_PAYOUT_BATCH_BLOCKS = 6;
/**
 * WHAT IS PAID ALREADY, WITH ITS KEYS (cross-family review finding 1, kanban #5247): each earlier payment as { ticket, claimKey, player } - kept
 * with the payment itself (served-file-payout-run.js), so the keys stay taken even when this seat holds no body of that claim (or a body that no
 * longer stands). A bare ticket id (an older row, or a fallback table's entry) takes its keys from the claim body held here; one whose keys
 * cannot be read at all is named in `unknown`, and nothing is paid until it is (a guess could pay one claim key twice).
 * -> { tickets: Set, claimKeys: Set, players: Set, unknown: [ticket ids] }
 */
export function slashPaidKeys(paid, claims) {
  const bodies = new Map();
  for (const c of claims || []) if (c && c.ticket && c.ticket.id != null && !bodies.has(String(c.ticket.id).toLowerCase())) bodies.set(String(c.ticket.id).toLowerCase(), c.ticket);
  const tickets = new Set(), claimKeys = new Set(), players = new Set(), unknown = [];
  const hex64 = (x) => (x != null && /^[0-9a-f]{64}$/i.test(String(x)) ? String(x).toLowerCase() : null);
  for (const p of paid || []) {
    const id = String(p && typeof p === 'object' ? p.ticket : p).toLowerCase();
    const body = bodies.get(id) || null;
    const ck = hex64(p && typeof p === 'object' ? p.claimKey : null) || hex64(body && body.player); // the claim key is the player key (ruling 16257)
    const pk = hex64(p && typeof p === 'object' ? p.player : null) || hex64(body && body.player);
    tickets.add(id);
    // the claim key always; the round key from the payment, or from a held body (a ticket that names none has none to take)
    if (!ck || (!pk && !body)) { unknown.push(id); continue; }
    claimKeys.add(ck); if (pk) players.add(pk);
  }
  return { tickets, claimKeys, players, unknown };
}
/**
 * WHAT IS DUE NOW: { due: [{ ticket, payTo, msat, player, claimKey }], reservesMsat (only once the window ended, else null), waitUntilMs, rule,
 * proRata, restsOn }. `restsOn` the tickets whose claims decide this list: those due, and the first one the escrow cannot cover (kanban #6149: a
 * holder asked to sign gets those claims). `paid` what earlier batches paid ([{ ticket, claimKey, player }], or bare ticket ids - slashPaidKeys), `escrowMsat` what the escrow
 * still holds. `nowMs` the evaluation cut-off: the caller passes chain time (the median time of the block the payout is judged at,
 * served-file-payout-run.js), so seats at the same block judge alike. `deferred` names why nothing is paid yet when an earlier payment's keys
 * cannot be read.
 * THE ESCROW BEARS THE FEE (kanban #7706), as a hold and a liquidation's escrow do (slash-release.js, liquidation-escrow.js): `feeSats({ payees,
 * scriptBytes })` what a spend that pays so many costs, `perSpend` the most it pays. A claim is covered only where the fee of its spend is too. Past the
 * window the fee comes off what is left for the reserves; where nothing is, off every claim alike: they share the escrow less the fees of all the
 * spends it takes to pay them, so a claim of the last spend gets the share of one of the first.
 */
export function slashPayoutDue({ rule = SLASH_PAYOUT_RULE, slash, claims, escrowMsat, nowMs, paid = [], lockedMsat = () => 0n, verify, feeSats = () => 0n, perSpend = Infinity }) {
  const from = slashWindowFromMs(slash);
  if (from === null) return { due: [], reservesMsat: null, refused: [], proRata: false, restsOn: [], waitUntilMs: null, rule, deferred: 'the slash names no confirmation time' };
  const end = from + SLASH_CLAIM_WINDOW_MS, over = nowMs >= end;
  if (rule !== 'in-order') throw new Error(`no payout rule ${rule}`);
  // THE KEYS ALREADY PAID ARE TAKEN FIRST (review of #5226 findings 1 and 6; cross-family review finding 1, kanban #5247): from the payments
  // themselves, not from whichever claim bodies this seat holds - a seat holding a paid ticket's id but another claim's body of the same claim key
  // never proposes that other claim. A paid id whose keys cannot be read defers the whole list.
  const taken = slashPaidKeys(paid, claims);
  if (taken.unknown.length) return { due: [], reservesMsat: null, refused: [], proRata: false, restsOn: [], waitUntilMs: over ? null : end, rule,
    deferred: `the keys of ${taken.unknown.length} paid ticket(s) cannot be read here (${taken.unknown[0].slice(0, 16)}...): no payout until they are` };
  const done = taken.tickets;
  // CLAIM ORDER, THE SAME AT EVERY SEAT: by the agreed claim time, ties by ticket id
  const order = (a, b) => (Number(a.atMs) - Number(b.atMs)) || (String(a.ticket.id) < String(b.ticket.id) ? -1 : String(a.ticket.id) > String(b.ticket.id) ? 1 : 0);
  const byTime = (claims || []).filter((c) => c && c.ticket && !done.has(String(c.ticket.id).toLowerCase())).sort(order);
  // every claim not paid yet judged in claim order (one per ticket, claim key and round key across all batches, the paid ones' keys taken)
  const r = validClaims({ slash, claims: byTime, lockedMsat, verify, taken });
  const open = r.ok.map((c) => ({ ticket: c.ticket, payTo: c.payTo, player: c.player, claimKey: c.claimKey, msat: c.owed }));
  let left = escrowMsat; const due = [], size = (list) => ({ payees: list.length, scriptBytes: list.reduce((n, p) => n + p.payTo.length / 2, 0) });
  if (!over) {
    let scriptBytes = 0;
    for (const p of open.slice(0, perSpend)) {
      scriptBytes += p.payTo.length / 2;
      if (p.msat + feeSats({ payees: due.length + 1, scriptBytes }) * 1000n > left) break;
      due.push(p); left -= p.msat;
    }
    return { due, reservesMsat: null, refused: r.refused, proRata: false, restsOn: open.slice(0, due.length + 1).map((p) => p.ticket), waitUntilMs: end, rule };
  }
  let fees = 0n;
  for (let i = 0; i === 0 || i < open.length; i += perSpend) fees += feeSats(size(open.slice(i, i + perSpend))) * 1000n;
  left = left > fees ? left - fees : 0n;
  const owed = open.reduce((a, p) => a + p.msat, 0n);
  const proRata = owed > left;
  for (const p of open) { const msat = proRata ? (p.msat * left) / owed : p.msat; if (msat > 0n) due.push({ ...p, msat }); }
  return { due, reservesMsat: left - due.reduce((a, p) => a + p.msat, 0n), refused: r.refused, proRata, restsOn: open.map((p) => p.ticket), waitUntilMs: null, rule };
}

/** THE PAYOUT LIST, SIGNED (the set's word on what an escrow pays): digest over slash id, each (ticket id, pay_to, msat) in order, reserves msat. */
export const SLASH_PAYOUT_TAG = 'ARENA/v1/SlashPayoutList';
export function slashPayoutDigest({ slashId, due, reservesMsat }) {
  const w = new Writer();
  w.bytes32(typeof slashId === 'string' ? fromHex(slashId) : slashId);
  w.u32(due.length);
  for (const d of due) { w.str(String(d.ticket)); const sc = fromHex(d.payTo); w.u16(sc.length); w.bytes(sc, sc.length); w.u64(BigInt(d.msat)); }
  w.u64(BigInt(reservesMsat ?? 0n));
  return taggedHash(SLASH_PAYOUT_TAG, w.finish());
}
