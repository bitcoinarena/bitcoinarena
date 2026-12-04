// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FRONTEND BUNDLE THIS NODE HOLDS (kanban #3969, spec §24C.2, §25A.7): the directory of the release it runs - PAGE-SHA256SUMS and
// the files it lists - served at /app/<bundle id>/<path> for the checks of §24C.2 (anyone's, the peers' PAGE_CHECK, arena-verify-node).
// Owner rulings #3930 (11980/11982): the frontend is one directory per release, opened at the main place, on IPFS or as a local file; the
// login is never on a node's page. So a node serves the bundle's bytes as DATA to be compared: never a file that differs from its line in
// the list, never a path the list does not name, and an HTML file with "content-disposition: attachment", so a browser that navigates to it
// downloads it instead of running the app at the node's origin (a fetch, which is how every check reads it, gets the same bytes).
//
// PAGE-SHA256SUMS (§24C.2): line 1 "arena-page-hashes/1"; line 2 "csp <policy>"; then "<sha256 hex>  <size>  <path>" per file, sorted by
// path. The bundle id is the SHA-256 of the file's bytes.
//
// TWO POLICIES WHILE LEGACY CLIENTS EXIST (kanban #3996 rulings 12080 Q1/Q2/Q4, as amended by #3978's 12083 (1), comment 12084): the
// in-page clients of the frozen legacy game ids (#3967) - the only game code a bundle may carry - are listed under the path prefix
// "legacy/", and a list that has any carries line 3 "csp-legacy <policy>" (and only then). "csp" is the strict policy of the entry
// documents - the verify page above all: no 'unsafe-eval', no blob: script, no 'unsafe-hashes', inline code by hash only. "csp-legacy" is
// the policy of the documents under legacy/ and of the app document (index.html, the app frame) for exactly as long as legacy/ exists; the
// first release after protocol 40 is the only version written drops both. Neither line carries frame-ancestors: every entry document
// carries its policy as a <meta http-equiv="Content-Security-Policy"> first in its <head> (inside the hashed bytes), which cannot forbid
// framing; a place that sends headers (a node's /app/) sends the same policy with frame-ancestors 'none' added (policyHeaderOf).
import { createHash } from 'node:crypto';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { isCompressedPoint } from '../../arena-protocol/src/point.js';

export const PAGE_HASHES_FILE = 'PAGE-SHA256SUMS';
export const PAGE_HASHES_HEAD = 'arena-page-hashes/1';
export const LEGACY_PREFIX = 'legacy/';
// THE MAIN PLACE (kanban #3996 ruling 12080 Q5, name fixed in card comment 12085): the GitHub organisation arena-verify, which holds the
// login page and nothing else - the first place of a release's PAGE-POINTER, and where a node's /app-config.json finds the checker
// (verify.html#check) when arena.conf names no other copy
export const MAIN_PLACE = 'https://arena-verify.github.io/';
export const MAIN_CHECKER = `${MAIN_PLACE}verify.html#check`;
/** The app document: it runs the legacy clients, so it carries csp-legacy for as long as the list has legacy/ (ruling 12083 (1)). */
export const APP_DOCUMENT = 'index.html';
export const isLegacyPath = (path) => String(path).startsWith(LEGACY_PREFIX);
const FILES_MOST = 4096, PATH_MOST = 256, LIST_BYTES_MOST = 1048576;
const PATH_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export const contentTypeOf = (path) => {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(path) || [])[1];
  return ({ html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8', json: 'application/json', map: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
    jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
    wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', webmanifest: 'application/manifest+json', data: 'application/octet-stream',
    unityweb: 'application/octet-stream', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4' })[String(ext || '').toLowerCase()]
    || 'application/octet-stream';
};
export const isHtml = (path) => /\.html?$/i.test(path);

/** PAGE-SHA256SUMS read: { csp, files: Map<path, { sha256, size }> }, or throws with the reason. */
export function parsePageHashes(bytes) {
  if (bytes.length > LIST_BYTES_MOST) throw new Error(`${PAGE_HASHES_FILE} is over ${LIST_BYTES_MOST} bytes`);
  const text = Buffer.from(bytes).toString('utf8');
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== PAGE_HASHES_HEAD) throw new Error(`line 1 is not "${PAGE_HASHES_HEAD}"`);
  if (!lines[1] || !lines[1].startsWith('csp ') || lines[1].length < 5 || /[\r\0]/.test(lines[1])) throw new Error('line 2 is not "csp <policy>"');
  const csp = lines[1].slice(4);
  const hasLegacyLine = !!lines[2] && lines[2].startsWith('csp-legacy ');
  if (hasLegacyLine && (lines[2].length < 12 || /[\r\0]/.test(lines[2]))) throw new Error('line 3 is not "csp-legacy <policy>"');
  const cspLegacy = hasLegacyLine ? lines[2].slice(11) : null;
  let first = hasLegacyLine ? 3 : 2;
  // THE ENTRY DOCUMENT, NAMED (kanban #4394 ruling 12711 Q2): an optional line "entry <path>" after the csp lines; without it the entry is
  // verify.html, else index.html (entryOf). A list naming an entry that is not one of its files does not stand.
  let entry = null;
  if (lines[first] && lines[first].startsWith('entry ')) { entry = lines[first].slice(6); first++; }
  const files = new Map();
  let last = null;
  for (const [i, line] of lines.slice(first).entries()) {
    const n = i + first + 1;
    const m = /^([0-9a-f]{64}) {2}(0|[1-9][0-9]{0,11}) {2}(.+)$/.exec(line);
    if (!m) throw new Error(`line ${n} is not "<sha256 hex>  <size>  <path>"`);
    const path = m[3];
    if (path.length > PATH_MOST || !PATH_RE.test(path) || path.split('/').some((p) => p === '.' || p === '..')) throw new Error(`line ${n}: ${JSON.stringify(path.slice(0, 64))} is not a bundle path`);
    if (last !== null && !(last < path)) throw new Error(`line ${n}: the paths are not sorted, each once`);
    last = path;
    files.set(path, { sha256: m[1], size: Number(m[2]) });
  }
  if (!files.size) throw new Error('the list names no file');
  if (entry !== null && !files.has(entry)) throw new Error(`the list names entry ${JSON.stringify(entry.slice(0, 64))}, which is not one of its files`);
  if (files.size > FILES_MOST) throw new Error(`the list names over ${FILES_MOST} files`);
  const legacy = [...files.keys()].some(isLegacyPath);
  if (legacy && cspLegacy === null) throw new Error(`the list names files under ${LEGACY_PREFIX} and has no "csp-legacy <policy>" line 3`);
  if (!legacy && cspLegacy !== null) throw new Error(`the list has a csp-legacy line and names no file under ${LEGACY_PREFIX}: the loose policy ends with them`);
  return { csp, cspLegacy, entry, files };
}

/** The policy a listed document carries (its meta and, at a place that sends headers, its header without frame-ancestors). */
export function policyOf({ csp, cspLegacy }, path) {
  if (cspLegacy && (isLegacyPath(path) || path === APP_DOCUMENT)) return cspLegacy;
  return csp;
}
/** The content-security-policy header a place that can send one sends with a listed file: its policy, frame-ancestors 'none' added. */
export const policyHeaderOf = (list, path) => `${policyOf(list, path)}; frame-ancestors 'none'`;

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

/**
 * The bundle in directory `dir` (none: no bundle). `held()` answers { ok: true, bundle, csp, files, dir } or { ok: false, why }; it reads
 * the list again only when its file changed. `file(path)` answers { ok, abs, size, type, why } for a listed path whose bytes are its line's:
 * each file is hashed once, again only when its size or mtime moved.
 */
export function appBundle(dir) {
  let kept = null, keptStamp = null;
  const checked = new Map();
  const stampOf = (p) => { const s = statSync(p); return `${s.size}:${s.mtimeMs}`; };
  const held = () => {
    if (!dir) return { ok: false, why: 'this node holds no frontend bundle (app_dir is not set and its release has none)' };
    const listPath = join(dir, PAGE_HASHES_FILE);
    let stamp;
    try { stamp = stampOf(listPath); } catch { return { ok: false, why: `this node holds no frontend bundle (no ${PAGE_HASHES_FILE} in its app directory)` }; }
    if (kept && keptStamp === stamp) return kept;
    try {
      const bytes = readFileSync(listPath);
      const { csp, cspLegacy, entry, files } = parsePageHashes(bytes);
      kept = { ok: true, bundle: createHash('sha256').update(bytes).digest('hex'), csp, cspLegacy, entry, files, dir, list: bytes };
    } catch (e) { kept = { ok: false, why: `this node's ${PAGE_HASHES_FILE} is not one: ${e.message}` }; }
    keptStamp = stamp; checked.clear();
    return kept;
  };
  const file = (path) => {
    const h = held();
    if (!h.ok) return { ok: false, status: 404, why: h.why };
    const want = h.files.get(path);
    if (!want) return { ok: false, status: 404, why: `bundle ${h.bundle.slice(0, 16)} lists no ${JSON.stringify(path.slice(0, 64))}` };
    const abs = join(h.dir, ...path.split('/'));
    let stamp;
    try { stamp = stampOf(abs); } catch { return { ok: false, status: 503, why: `this node is missing ${path} of its bundle` }; }
    let c = checked.get(path);
    if (!c || c.stamp !== stamp) {
      let ok = false;
      try { ok = statSync(abs).size === want.size && sha256File(abs) === want.sha256; } catch { ok = false; }
      c = { stamp, ok }; checked.set(path, c);
    }
    if (!c.ok) return { ok: false, status: 503, why: `this node's ${path} does not match its line in ${PAGE_HASHES_FILE}: not served` };
    return { ok: true, abs, size: want.size, sha256: want.sha256, type: contentTypeOf(path), csp: policyHeaderOf(h, path), bundle: h.bundle };
  };
  return { held, file, stream: (abs) => createReadStream(abs) };
}

/** PAGE-SHA256SUMS written (§24C.2): the csp line(s), then each file's line sorted by path (byte order). Round-trips with parsePageHashes. */
export function pageHashesText({ csp, cspLegacy = null, entry = null, files }) {
  for (const c of [csp, ...(cspLegacy === null ? [] : [cspLegacy])]) if (typeof c !== 'string' || !c || /[\r\n\0]/.test(c)) throw new Error('a csp is one line');
  const lines = Object.keys(files).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((p) => { const b = Buffer.from(files[p]); return `${createHash('sha256').update(b).digest('hex')}  ${b.length}  ${p}`; });
  if (entry !== null && (typeof entry !== 'string' || !Object.prototype.hasOwnProperty.call(files, entry))) throw new Error('the entry is one of the listed files');
  const text = Buffer.from([PAGE_HASHES_HEAD, `csp ${csp}`, ...(cspLegacy === null ? [] : [`csp-legacy ${cspLegacy}`]), ...(entry === null ? [] : [`entry ${entry}`]), ...lines].join('\n') + '\n');
  parsePageHashes(text);   // nothing written that a node would not read
  return text;
}

// PAGE-POINTER (kanban #3996, spec §24C.4 + §24C.5): line 1 "arena-page-pointer/1", then "publisher <id>", "version <release version>",
// "seq <n>", one or more "place <https address>" (the first is the main place), "cid <the directory's CIDv1, base32>", "bundle <bundle id>".
// Under the release's signatures as a line of its SHA256SUMS; no other pointer is an authority.
export const PAGE_POINTER_FILE = 'PAGE-POINTER';
export const PAGE_POINTER_HEAD = 'arena-page-pointer/1';
const HEX64 = /^[0-9a-f]{64}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const CID_RE = /^b[a-z2-7]{58,120}$/;
const placeOk = (p) => { try { const u = new URL(p); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && p === u.href && p.length <= 512; } catch { return false; } };

export function pagePointerText({ publisher, version, seq, places, cid, bundle }) {
  const p = { publisher, version, seq, places, cid, bundle };
  const text = Buffer.from([PAGE_POINTER_HEAD, `publisher ${publisher}`, `version ${version}`, `seq ${seq}`, ...(places || []).map((x) => `place ${x}`),
    `cid ${cid}`, `bundle ${bundle}`].join('\n') + '\n');
  const back = parsePagePointer(text);
  if (JSON.stringify(back) !== JSON.stringify({ ...p, places: [...places] })) throw new Error('the pointer does not read back as written');
  return text;
}

/** PAGE-POINTER read: { publisher, version, seq, places, cid, bundle }, or throws with the reason. Nothing else is in it. */
export function parsePagePointer(bytes) {
  if (bytes.length > 8192) throw new Error(`${PAGE_POINTER_FILE} is over 8192 bytes`);
  const lines = Buffer.from(bytes).toString('utf8').split('\n');
  if (lines[lines.length - 1] !== '') throw new Error('the pointer does not end with a newline');
  lines.pop();
  if (lines[0] !== PAGE_POINTER_HEAD) throw new Error(`line 1 is not "${PAGE_POINTER_HEAD}"`);
  const take = (i, key, re) => {
    const l = lines[i] || '';
    if (!l.startsWith(`${key} `)) throw new Error(`line ${i + 1} is not "${key} <...>"`);
    const v = l.slice(key.length + 1);
    if (!re(v)) throw new Error(`line ${i + 1}: ${JSON.stringify(v.slice(0, 64))} is not a ${key}`);
    return v;
  };
  const publisher = take(1, 'publisher', (v) => HEX64.test(v));
  const version = take(2, 'version', (v) => VERSION_RE.test(v));
  const seq = Number(take(3, 'seq', (v) => /^(0|[1-9][0-9]{0,14})$/.test(v)));
  const places = [];
  let i = 4;
  while (lines[i] && lines[i].startsWith('place ')) { places.push(take(i, 'place', placeOk)); i++; }
  if (!places.length) throw new Error(`line ${i + 1}: the pointer names no place (one or more "place <https address>")`);
  if (places.length > 16) throw new Error('the pointer names over 16 places');
  if (new Set(places).size !== places.length) throw new Error('a place is named twice');
  const cid = take(i, 'cid', (v) => CID_RE.test(v));
  const bundle = take(i + 1, 'bundle', (v) => HEX64.test(v));
  if (lines.length !== i + 2) throw new Error(`line ${i + 3}: the pointer has nothing after "bundle"`);
  return { publisher, version, seq, places, cid, bundle };
}

/** The SHA-256 SHA256SUMS names for `name` ("<hex>  <name>" or "<hex> *<name>"), or null. */
export function sumsLine(sums, name) {
  for (const l of Buffer.from(sums).toString('utf8').split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l.replace(/\r$/, ''));
    if (m && m[2] === name) return m[1];
  }
  return null;
}

/**
 * THE PAYOUT KEY /app-config.json NAMES (kanban #3996 ruling 12080 Q6, spec §0A.8, §24C.3 (B) 9, §25A.7): "frontend_pk", the 33-byte
 * compressed key (66 hex) an entry made on that node names, paid the bringing site's share of the nodes' fee. `conf` is arena.conf
 * frontend_pk: unset - the node's own fee key `ownKey` (an operator has nothing to do); "none" - null, the entries name no frontend; a key
 * that is not a curve point - null as well (nothing is named rather than a key nobody holds). Data only: the app checks its form.
 */
export function appConfigFrontendPk(conf, ownKey) {
  const v = String(conf ?? '').trim().toLowerCase();
  const point = (h) => /^0[23][0-9a-f]{64}$/.test(h) && isCompressedPoint(Uint8Array.from(Buffer.from(h, 'hex')));
  if (!v) return point(String(ownKey || '').toLowerCase()) ? String(ownKey).toLowerCase() : null;
  if (v === 'none') return null;
  return point(v) ? v : null;
}
