// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE SOFTWARE RUNS ON THIS NODE (kanban #3929, spec §27A.10, RULED 2026-11-28): a publisher offers software, the operator decides
// whose software runs on his node, the nodes together decide which rules apply. Bitcoin Arena is one publisher among any number.
//
// A PUBLISHER IS A KEY SET, NOTHING ELSE: 2..16 distinct Ed25519 keys and a threshold >= 2 (the #3920 shape). Its id is
//   SHA-256("arena-release-publisher/1" || canonical bytes of its FIRST key set, seq 0)
// where the canonical bytes are JSON.stringify({ seq: 0, threshold, keys }) with the keys in lower-case hex, sorted. A rotation
// (KEYSET-<seq>.json signed by the threshold of the current set, release-verify.js keysetChange) keeps the id; a node never takes a lower
// seq. A name is only a label: two publishers with the same name have different ids.
//
// THE TRUST LIST, one file per node: <home>/release-publishers.json (arena.conf release_publishers= names another path)
//   { format: "arena-release-publishers/1", follow: <id or null>, auto_update: bool,
//     publishers: [ { id, name, genesis: { threshold, keys }, keyset: { seq, threshold, keys }, sources: [https .../latest.json], added_ms } ] }
// genesis is what the id is the hash of (checked at every read); keyset is the newest set this node verified from it. `follow` names the
// one publisher whose releases the node installs by itself; the others are trusted for a release the operator installs by hand.
// auto_update false, or follow null: the node never installs by itself.
//
// A RELEASE IS TAKEN only when at least threshold distinct keys of ONE listed publisher's current set signed its SHA256SUMS: the
// signatures of different publishers never add up (verifyRelease checks each publisher on its own). latest.json is an offer only.
//
// A NODE FROM BEFORE THIS RULE has no file: it keeps updating as it did - the pinned Bitcoin Arena set (and the set it kept in
// release-keyset.json), auto update as arena.conf says - and its owner page asks the question once (legacyTrust, `legacy: true`).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute, basename } from 'node:path';
import { PINNED_KEYSET, validKeyset, resolveKeyset, sumsVerdict, keptKeyset, keepKeyset, parseSums } from './release-verify.js';

export const PUBLISHERS_FORMAT = 'arena-release-publishers/1';
export const PUBLISHER_DOMAIN = 'arena-release-publisher/1';
export const PUBLISHER_STRING_PREFIX = 'arena-publisher:';
export const MAX_PUBLISHER_KEYS = 16;
export const MAX_SOURCES = 8;
/** What the installer and the owner page say when a node follows nobody (spec §27A.10, the installer's "no"). */
export const NO_PUBLISHER_SENTENCE = 'This node will not update by itself until you add a publisher.';

const HEX64 = /^[0-9a-f]{64}$/;

/** A publisher's first key set: { threshold, keys } with 2..16 distinct 64-hex keys and 2 <= threshold <= keys; or null. */
export function validGenesis(g) {
  if (!g || typeof g !== 'object' || !Array.isArray(g.keys) || g.keys.length > MAX_PUBLISHER_KEYS) return null;
  const s = validKeyset({ seq: 0, threshold: g.threshold, keys: g.keys });
  return s ? { threshold: s.threshold, keys: s.keys } : null;
}

/** The canonical bytes a publisher's id hashes: its first set, seq 0, keys sorted. */
export function genesisBytes(g) {
  const v = validGenesis(g);
  if (!v) throw new Error('not a publisher key set: 2..16 distinct 64-hex keys and a threshold of at least 2');
  return Buffer.from(JSON.stringify({ seq: 0, threshold: v.threshold, keys: [...v.keys].sort() }));
}

/** The publisher's id (64 hex) from its first key set. */
export function publisherId(genesis) {
  return createHash('sha256').update(Buffer.concat([Buffer.from(PUBLISHER_DOMAIN), genesisBytes(genesis)])).digest('hex');
}

/** The first 16 hex of an id, shown beside every name. */
export const shortId = (id) => String(id || '').slice(0, 16);

/** Sources a node reads a publisher's latest.json from: https URLs only, at most MAX_SOURCES. */
export function validSources(list) {
  const out = [];
  for (const u of Array.isArray(list) ? list : []) {
    try { const x = new URL(String(u)); if (x.protocol === 'https:' && !x.username && !x.password && !out.includes(x.href)) out.push(x.href); } catch { /* not a URL */ }
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

const cleanName = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64) || 'Unnamed publisher';

/** The Bitcoin Arena publisher: the pinned 2-of-3 set of kanban #3920. The installer's built-in set - it only fills in the question. */
export const BITCOIN_ARENA = Object.freeze({
  name: 'Bitcoin Arena',
  genesis: Object.freeze({ threshold: PINNED_KEYSET.threshold, keys: Object.freeze([...PINNED_KEYSET.keys]) }),
  sources: Object.freeze(['https://testnet.bitcoinarena.io/release/latest.json']),
});
export const BITCOIN_ARENA_ID = publisherId(BITCOIN_ARENA.genesis);

/** The string an operator copies to add a publisher: arena-publisher:<base64url of { name, genesis, sources }>. */
export function publisherString(p) {
  const genesis = validGenesis(p && p.genesis);
  if (!genesis) throw new Error('not a publisher key set');
  return PUBLISHER_STRING_PREFIX + Buffer.from(JSON.stringify({ name: cleanName(p.name), genesis, sources: validSources(p.sources) })).toString('base64url');
}

/** A publisher string read: { ok, publisher: { id, name, genesis, sources } } or { ok: false, why }. */
export function parsePublisherString(text) {
  const s = String(text || '').trim();
  if (!s.startsWith(PUBLISHER_STRING_PREFIX)) return { ok: false, why: `a publisher is added from its string, which starts with ${PUBLISHER_STRING_PREFIX}` };
  let j;
  try { j = JSON.parse(Buffer.from(s.slice(PUBLISHER_STRING_PREFIX.length), 'base64url').toString('utf8')); } catch { return { ok: false, why: 'that publisher string is not readable (base64url of JSON)' }; }
  const genesis = validGenesis(j && j.genesis);
  if (!genesis) return { ok: false, why: 'that publisher string names no valid key set (2..16 distinct keys, a threshold of at least 2)' };
  return { ok: true, publisher: { id: publisherId(genesis), name: cleanName(j.name), genesis, sources: validSources(j.sources) } };
}

/** One list entry, checked: its id is the hash of its genesis, its keyset well formed and not below seq 0. -> entry or { why }. */
export function checkEntry(e) {
  if (!e || typeof e !== 'object') return { why: 'not an entry' };
  const genesis = validGenesis(e.genesis);
  if (!genesis) return { why: `publisher ${shortId(e.id)}: its first key set is not valid` };
  const id = publisherId(genesis);
  if (String(e.id || '').toLowerCase() !== id) return { why: `publisher ${shortId(e.id)}: its id is not the hash of its first key set (${shortId(id)})` };
  let keyset = e.keyset ? validKeyset(e.keyset) : null;
  if (e.keyset && !keyset) return { why: `publisher ${shortId(id)}: its current key set is not valid` };
  if (!keyset || keyset.seq === 0) keyset = { seq: 0, ...genesis };
  return { id, name: cleanName(e.name), genesis, keyset, sources: validSources(e.sources), added_ms: Number.isSafeInteger(e.added_ms) ? e.added_ms : 0 };
}

/** An entry for a publisher added now. */
export const entryOf = (p, nowMs = Date.now()) => checkEntry({ id: publisherId(p.genesis), name: p.name, genesis: p.genesis, sources: p.sources, added_ms: nowMs });

/** An empty list (the installer's "no"). */
export const emptyTrust = () => ({ format: PUBLISHERS_FORMAT, follow: null, auto_update: false, publishers: [] });

/** The installer's answer as a list: yes = `publisher` (Bitcoin Arena by default) added and followed, auto_update on; no = empty. */
export function trustAnswer(yes, publisher = BITCOIN_ARENA, nowMs = Date.now()) {
  if (!yes) return emptyTrust();
  const e = entryOf(publisher, nowMs);
  return { format: PUBLISHERS_FORMAT, follow: e.id, auto_update: true, publishers: [e] };
}

/** Where this node's list is: arena.conf release_publishers (absolute, or relative to the home), else <home>/release-publishers.json. */
export function trustPath(home, conf = {}) {
  const p = String((conf && conf.release_publishers) || '').trim();
  return p ? (isAbsolute(p) ? p : join(home, p)) : join(home, 'release-publishers.json');
}

/** A list normalized: invalid entries dropped (each with why), one entry per id, follow only an id in the list. */
export function normalizeTrust(j) {
  const why = [];
  if (!j || typeof j !== 'object' || j.format !== PUBLISHERS_FORMAT) return { trust: emptyTrust(), why: [`not a ${PUBLISHERS_FORMAT} file: nothing trusted`] };
  const seen = new Map();
  for (const raw of Array.isArray(j.publishers) ? j.publishers : []) {
    const e = checkEntry(raw);
    if (e.why) { why.push(e.why); continue; }
    if (!seen.has(e.id)) seen.set(e.id, e);
    else if (e.keyset.seq > seen.get(e.id).keyset.seq) seen.set(e.id, e);
  }
  const publishers = [...seen.values()];
  const follow = j.follow && seen.has(String(j.follow).toLowerCase()) ? String(j.follow).toLowerCase() : null;
  if (j.follow && !follow) why.push(`follow names ${shortId(j.follow)}, which is not in the list: this node follows nobody`);
  return { trust: { format: PUBLISHERS_FORMAT, follow, auto_update: j.auto_update === true, publishers }, why };
}

/**
 * A NODE FROM BEFORE THE LIST (no file): it keeps updating as it did - the Bitcoin Arena set, newest of the pinned one and the one it kept in
 * release-keyset.json, followed; auto update on (arena.conf auto_update still turns it off). `legacy: true` - the owner page asks once.
 */
export function legacyTrust(home) {
  const e = entryOf(BITCOIN_ARENA, 0);
  const kept = home ? keptKeyset(home) : null;
  if (kept && kept.seq > e.keyset.seq) e.keyset = kept;
  return { format: PUBLISHERS_FORMAT, follow: e.id, auto_update: true, publishers: [e], legacy: true };
}

/** This node's list: { exists, path, trust, why: [] }; a node without the file gets legacyTrust (exists false). */
export function readTrust(home, conf = {}) {
  const path = trustPath(home, conf);
  if (!existsSync(path)) return { exists: false, path, trust: legacyTrust(home), why: [] };
  let j;
  try { j = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { return { exists: true, path, trust: emptyTrust(), why: [`${path} is not readable JSON (${e.message}): nothing trusted`] }; }
  const n = normalizeTrust(j);
  return { exists: true, path, trust: n.trust, why: n.why };
}

/** The list written whole (tmp + rename), as normalizeTrust leaves it. */
export function writeTrust(path, trust) {
  const { trust: t } = normalizeTrust({ ...trust, format: PUBLISHERS_FORMAT });
  const out = { format: PUBLISHERS_FORMAT, follow: t.follow, auto_update: t.auto_update, publishers: t.publishers };
  writeFileSync(`${path}.tmp`, JSON.stringify(out, null, 2) + '\n', { mode: 0o644 });
  renameSync(`${path}.tmp`, path);
  return out;
}

/**
 * A change of the list, as the owner page and the installer make it. `op`:
 *   { add: <publisher string> }            added (not followed); the same id again keeps the entry and takes the new name/sources
 *   { remove: <id> }                       out at once; follow null when it was the followed one (the running software stays)
 *   { follow: <id | null> }                the one whose releases install by themselves
 *   { auto_update: bool }
 *   { name: <id>, to: <label> }            the label only
 *   { answer: true | false }               the installer's question (a node from before the list, asked once on the owner page)
 * -> { ok, trust, publisher? } or { ok: false, why }.
 */
export function changeTrust(trust, op, nowMs = Date.now()) {
  const t = { ...(trust && trust.format === PUBLISHERS_FORMAT ? trust : emptyTrust()), publishers: [...((trust && trust.publishers) || [])] };
  delete t.legacy;
  if (op && 'answer' in op) {
    if (op.answer === true) {
      const has = t.publishers.find((p) => p.id === BITCOIN_ARENA_ID);
      if (!has) t.publishers.push(entryOf(BITCOIN_ARENA, nowMs));
      return { ok: true, trust: { ...t, follow: BITCOIN_ARENA_ID, auto_update: true } };
    }
    if (op.answer === false) return { ok: true, trust: emptyTrust() };
    return { ok: false, why: 'the answer is yes or no' };
  }
  if (op && op.add !== undefined) {
    const r = parsePublisherString(op.add);
    if (!r.ok) return r;
    const at = t.publishers.findIndex((p) => p.id === r.publisher.id);
    if (at >= 0) t.publishers[at] = { ...t.publishers[at], name: r.publisher.name, sources: r.publisher.sources.length ? r.publisher.sources : t.publishers[at].sources };
    else t.publishers.push(entryOf(r.publisher, nowMs));
    return { ok: true, trust: t, publisher: r.publisher, already: at >= 0 };
  }
  if (op && op.remove !== undefined) {
    const id = String(op.remove || '').toLowerCase();
    if (!t.publishers.some((p) => p.id === id)) return { ok: false, why: `no publisher ${shortId(id)} in this node's list` };
    t.publishers = t.publishers.filter((p) => p.id !== id);
    if (t.follow === id) t.follow = null;
    return { ok: true, trust: t };
  }
  if (op && 'follow' in op) {
    if (op.follow === null || op.follow === '') return { ok: true, trust: { ...t, follow: null } };
    const id = String(op.follow).toLowerCase();
    if (!t.publishers.some((p) => p.id === id)) return { ok: false, why: `no publisher ${shortId(id)} in this node's list: add it first` };
    return { ok: true, trust: { ...t, follow: id } };
  }
  if (op && 'auto_update' in op) return typeof op.auto_update === 'boolean' ? { ok: true, trust: { ...t, auto_update: op.auto_update } } : { ok: false, why: 'auto_update is true or false' };
  if (op && op.name !== undefined) {
    const id = String(op.name).toLowerCase(), at = t.publishers.findIndex((p) => p.id === id);
    if (at < 0) return { ok: false, why: `no publisher ${shortId(id)} in this node's list` };
    t.publishers[at] = { ...t.publishers[at], name: cleanName(op.to) };
    return { ok: true, trust: t };
  }
  return { ok: false, why: 'no such change of the publisher list' };
}

/** Does this node install by itself: the list's auto_update on and a followed publisher. */
export const followsSomeone = (trust) => !!(trust && trust.auto_update === true && trust.follow && (trust.publishers || []).some((p) => p.id === trust.follow));
/** The followed entry, or null. */
export const followed = (trust) => (trust && trust.follow ? (trust.publishers || []).find((p) => p.id === trust.follow) || null : null);

/**
 * Is this SHA256SUMS a release of a trusted publisher: at least threshold distinct keys of ONE listed publisher's current set (its kept
 * set, then the key-set changes `keysets` that follow it) signed it. `only`: a publisher id - the automatic update checks the followed one
 * alone. Signatures of different publishers never add up. -> { ok, publisher: entry, keyset, keys } or { ok: false, why, tried }.
 */
export function verifyRelease({ sums, sig, sigs, keysets = [], trust, only = null }) {
  const list = ((trust && trust.publishers) || []).filter((p) => !only || p.id === only);
  if (!list.length) return { ok: false, why: only ? `the followed publisher ${shortId(only)} is not in this node's list` : 'this node trusts no release publisher: add one on the owner page', tried: [] };
  const tried = [];
  for (const p of list) {
    const { keyset, why: chainWhy } = resolveKeyset(keysets, p.keyset, { seq: 0, ...p.genesis });
    if (!keyset) { tried.push(`${chainWhy} - ${p.name} (${shortId(p.id)})`); continue; }
    const v = sumsVerdict(sums, { sig, sigs, keyset });
    if (v.ok) return { ok: true, publisher: p, keyset, keys: v.keys };
    tried.push(`${v.why}${chainWhy ? ` (${chainWhy})` : ''} - ${p.name} (${shortId(p.id)})`);
  }
  return { ok: false, why: tried.length === 1 ? tried[0] : `no trusted publisher signed this release: ${tried.join('; ')}`, tried };
}

/** The list with publisher `id`'s current set raised to `keyset` when that is newer (never back to a lower seq). -> { trust, changed }. */
export function raiseKeyset(trust, id, keyset) {
  const s = validKeyset(keyset);
  let changed = false;
  const publishers = ((trust && trust.publishers) || []).map((p) => {
    if (p.id !== id || !s || s.seq <= p.keyset.seq) return p;
    changed = true;
    return { ...p, keyset: s };
  });
  return { trust: { ...trust, publishers }, changed };
}

/** The key set of one publisher a latest.json (an offer) is checked with: its current set. */
export const offerKeyset = (entry) => (entry ? { seq: entry.keyset.seq, threshold: entry.keyset.threshold, keys: entry.keyset.keys } : null);

/** The mark beside an unpacked release naming its publisher and SHA256SUMS: releases/.publisher-<base> (GET /release/running). */
export const publisherMarkPath = (releasesDir, base) => join(releasesDir, `.publisher-${base}`);
// kanban #3996 (spec §24C.2): the checked SHA256SUMS and its signatures are kept beside the mark too - releases/.sums-<base> and
// .sigs-<base> - so the node answers GET /release/sums and /release/sums.sigs for the release it runs
export const releaseSumsPath = (releasesDir, base) => join(releasesDir, `.sums-${base}`);
export const releaseSigsPath = (releasesDir, base) => join(releasesDir, `.sigs-${base}`);
export function writePublisherMark(releasesDir, base, { publisher, sums, sigs = null }) {
  try {
    const sumsHash = createHash('sha256').update(Buffer.from(sums)).digest('hex');
    writeFileSync(releaseSumsPath(releasesDir, base), Buffer.from(sums));
    if (typeof sigs === 'string' && sigs.trim()) writeFileSync(releaseSigsPath(releasesDir, base), sigs);
    writeFileSync(publisherMarkPath(releasesDir, base), JSON.stringify({ publisher: publisher || null, sums: sumsHash }) + '\n');
    return true;
  } catch { return false; }
}
/** The SHA256SUMS (bytes) and SHA256SUMS.sigs (text) kept for an installed release, each null when not kept or not the mark's sums. */
export function readReleaseSums(releasesDir, base) {
  const mark = readPublisherMark(releasesDir, base);
  let sums = null, sigs = null;
  try { sums = readFileSync(releaseSumsPath(releasesDir, base)); } catch { sums = null; }
  if (sums && createHash('sha256').update(sums).digest('hex') !== mark.sums) sums = null;
  if (sums) { try { sigs = readFileSync(releaseSigsPath(releasesDir, base), 'utf8'); } catch { sigs = null; } }
  return { sums, sigs, publisher: mark.publisher };
}
export function readPublisherMark(releasesDir, base) {
  try { const j = JSON.parse(readFileSync(publisherMarkPath(releasesDir, base), 'utf8')); return { publisher: HEX64.test(j.publisher) ? j.publisher : null, sums: HEX64.test(j.sums) ? j.sums : null }; }
  catch { return { publisher: null, sums: null }; }
}

/** The list as the owner page shows it: each with its short id; the question still open on a node from before the list. */
export function trustView(r) {
  const t = r.trust;
  return { path: r.path, exists: r.exists, ask: !r.exists, follow: t.follow, auto_update: t.auto_update, installsByItself: followsSomeone(t),
    sentence: followsSomeone(t) ? null : NO_PUBLISHER_SENTENCE, why: r.why || [],
    publishers: t.publishers.map((p) => ({ id: p.id, short: shortId(p.id), name: p.name, followed: p.id === t.follow, threshold: p.keyset.threshold, keys: p.keyset.keys.length, seq: p.keyset.seq,
      sources: p.sources, string: publisherString(p), bitcoinArena: p.id === BITCOIN_ARENA_ID })),
    bitcoinArena: { id: BITCOIN_ARENA_ID, short: shortId(BITCOIN_ARENA_ID), name: BITCOIN_ARENA.name, string: publisherString(BITCOIN_ARENA) } };
}

/** The installer's question for `publisher` (Bitcoin Arena by default), as the spec words it. */
export const trustQuestion = (publisher = BITCOIN_ARENA) =>
  `Trust ${publisher.name} (${shortId(publisherId(publisher.genesis))}) as a release publisher and take its updates automatically?`;

/**
 * The headless install's flags: --trust-publisher <string or id> or --no-publisher. An id is only taken when it is Bitcoin Arena's (the one
 * set this installer carries); another publisher is named by its string. -> { given: false } | { given: true, yes, publisher? } | { ok: false, why }.
 */
export function publisherFlag(args) {
  const no = args.includes('--no-publisher');
  const at = args.indexOf('--trust-publisher');
  if (no && at >= 0) return { ok: false, why: '--trust-publisher and --no-publisher: name one' };
  if (no) return { ok: true, given: true, yes: false };
  if (at < 0) return { ok: true, given: false };
  const v = String(args[at + 1] || '').trim();
  if (!v || v.startsWith('--')) return { ok: false, why: '--trust-publisher takes a publisher string (arena-publisher:...) or Bitcoin Arena\'s id' };
  if (HEX64.test(v.toLowerCase()) || /^[0-9a-f]{16}$/.test(v.toLowerCase())) {
    if (!BITCOIN_ARENA_ID.startsWith(v.toLowerCase())) return { ok: false, why: `${v} is not the id of a publisher this installer knows: give that publisher's string (arena-publisher:...)` };
    return { ok: true, given: true, yes: true, publisher: BITCOIN_ARENA };
  }
  const r = parsePublisherString(v);
  if (!r.ok) return r;
  return { ok: true, given: true, yes: true, publisher: r.publisher };
}

/**
 * An asset checked against a trusted publisher (verifyRelease) and the line SHA256SUMS names for it. Answers checkAsset's shape plus the
 * publisher: { ok, why, sha256, keys, keyset, publisher }. `trust` the node's list; `only` the followed id for an automatic update.
 */
export function checkAssetTrusted({ file, bytes = null, sums, sig, sigs, keysets = [], trust, only = null }) {
  const v = verifyRelease({ sums, sig, sigs, keysets, trust, only });
  if (!v.ok) return { ok: false, why: v.why, keys: [], keyset: null, publisher: null };
  const name = basename(file);
  const map = parseSums(sums);
  if (!map) return { ok: false, why: 'SHA256SUMS is malformed or repeats a file name', keys: v.keys, keyset: v.keyset, publisher: v.publisher };
  const expected = map.get(name);
  if (!expected) return { ok: false, why: `SHA256SUMS names no ${name}`, keys: v.keys, keyset: v.keyset, publisher: v.publisher };
  // prepub K-22 (kanban #4877): the caller's bytes, read once, are what is hashed - and what it then unpacks (stageAsset)
  const sha256 = createHash('sha256').update(bytes ?? readFileSync(file)).digest('hex');
  return sha256 === expected ? { ok: true, sha256, keys: v.keys, keyset: v.keyset, publisher: v.publisher }
    : { ok: false, why: `${name} is not the signed file (sha256 ${sha256.slice(0, 16)}, signed ${expected.slice(0, 16)})`, sha256, keys: v.keys, keyset: v.keyset, publisher: v.publisher };
}

/**
 * PREPUB K-22 (kanban #4877): `bytes` - the asset as it was checked - in a private copy under the asset's own name (a mkdtemp directory,
 * the file 0600), for tar to unpack: the asset's path could hold other bytes by then. -> the copy's path
 */
export function stageAsset(file, bytes) {
  const copy = join(mkdtempSync(join(tmpdir(), 'arena-update-')), basename(file));
  writeFileSync(copy, bytes, { mode: 0o600 });
  return copy;
}

/**
 * After a verified release: the publisher's newer key set kept - in the list when the node has one, else (a node from before the list) in
 * release-keyset.json as #3920 did. -> true when a newer set was kept.
 */
export function keepVerifiedKeyset(home, r, { publisherId: id, keyset }) {
  if (!keyset) return false;
  if (!r.exists) return keepKeyset(home, keyset);
  const { trust, changed } = raiseKeyset(r.trust, id, keyset);
  if (changed) { try { writeTrust(r.path, trust); } catch { return false; } }
  return changed;
}
