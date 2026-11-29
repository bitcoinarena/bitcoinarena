// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FRONTEND BUNDLE THIS NODE HOLDS (kanban #3969, spec §24C.2, §25A.7): the directory of the release it runs - PAGE-SHA256SUMS and
// the files it lists - served at /app/<bundle id>/<path> for the checks of §24C.2 (anyone's, the peers' PAGE_CHECK, arena-verify-node).
// Owner rulings #3930 (11980/11982): the frontend is one directory per release, opened at the main place, on IPFS or as a local file; the
// login is never on a node's page. So a node serves the bundle's bytes as DATA to be compared: never a file that differs from its line in
// the list, never a path the list does not name, and an HTML file with "content-disposition: attachment", so a browser that navigates to it
// downloads it instead of running the app at the node's origin (a fetch, which is how every check reads it, gets the same bytes).
//
// PAGE-SHA256SUMS (§24C.2): line 1 "arena-page-hashes/1"; line 2 "csp <header>"; then "<sha256 hex>  <size>  <path>" per file, sorted by
// path. The bundle id is the SHA-256 of the file's bytes.
import { createHash } from 'node:crypto';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { join } from 'node:path';

export const PAGE_HASHES_FILE = 'PAGE-SHA256SUMS';
export const PAGE_HASHES_HEAD = 'arena-page-hashes/1';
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
  if (!lines[1] || !lines[1].startsWith('csp ') || lines[1].length < 5 || /[\r\0]/.test(lines[1])) throw new Error('line 2 is not "csp <header>"');
  const csp = lines[1].slice(4);
  const files = new Map();
  let last = null;
  for (const [i, line] of lines.slice(2).entries()) {
    const m = /^([0-9a-f]{64}) {2}(0|[1-9][0-9]{0,11}) {2}(.+)$/.exec(line);
    if (!m) throw new Error(`line ${i + 3} is not "<sha256 hex>  <size>  <path>"`);
    const path = m[3];
    if (path.length > PATH_MOST || !PATH_RE.test(path) || path.split('/').some((p) => p === '.' || p === '..')) throw new Error(`line ${i + 3}: ${JSON.stringify(path.slice(0, 64))} is not a bundle path`);
    if (last !== null && !(last < path)) throw new Error(`line ${i + 3}: the paths are not sorted, each once`);
    last = path;
    files.set(path, { sha256: m[1], size: Number(m[2]) });
  }
  if (!files.size) throw new Error('the list names no file');
  if (files.size > FILES_MOST) throw new Error(`the list names over ${FILES_MOST} files`);
  return { csp, files };
}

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
      const { csp, files } = parsePageHashes(bytes);
      kept = { ok: true, bundle: createHash('sha256').update(bytes).digest('hex'), csp, files, dir, list: bytes };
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
    return { ok: true, abs, size: want.size, sha256: want.sha256, type: contentTypeOf(path), csp: h.csp, bundle: h.bundle };
  };
  return { held, file, stream: (abs) => createReadStream(abs) };
}
