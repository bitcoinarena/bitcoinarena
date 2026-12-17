// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE'S /site/ FILES COMPRESSED (kanban #4531, the owner 2026-12-12: "verifying files" and the move to the node too slow; measured: a
// seat sent arena-client.js as 3,554,566 bytes, no content-encoding - "no-transform" keeps the tunnel from compressing - where GitHub Pages
// sends the same file gzipped in 1,119,408). A text file the asker takes brotli or gzip for is sent compressed, made once per file hash and
// kept (at most SITE_COMPRESSED_KEPT_BYTES of compressed bytes). The bytes the browser hands the page are the file's own - the guard and the
// login page hash those, so nothing about the check changes. Binary files that are compressed already (png, webp, brotli .unityweb) go as they are.
// THE COMPRESSING NEVER ON THE SEAT'S THREAD (kanban #4784): made in zlib's thread pool behind the first ask, which is answered plain.
// THE HOSTED GAMES' /asset/ FILES TOO (kanban #5194, measured 2026-12-16: a seat sent the hosted client library, /asset/74049eb0..., as
// 3,357,089 plain bytes - 4.1 s of a first play at a hoster; brotli makes 863,765 of it). An asset's address is its hash and it is cached a
// year, so its first ask waits for the compressed bytes (compressedOf, at most a few seconds, still off the seat's thread) instead of being
// answered plain - a plain first answer would be the one the browser keeps. One file is compressed at a time (zlib's pool is the seat's fs
// pool too), and the bytes read are compressed only when they are the file's hash (a file changed between the check and the read is not kept).
import { brotliCompress, gzip, constants } from 'node:zlib';
import { readFile } from 'node:fs';
import { createHash } from 'node:crypto';

export const SITE_COMPRESSED_KEPT_BYTES = 64 * 1024 * 1024;
const TEXT = /^(text\/|application\/(javascript|json|xml|wasm)|image\/svg)/;
const kept = new Map();   // `${sha}|${enc}` -> Buffer
let keptBytes = 0;

/** The encodings an Accept-Encoding header takes (a q of 0 refuses one), lower case. */
function takes(acceptEncoding) {
  const out = new Set();
  for (const part of String(acceptEncoding || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((x) => x.trim());
    if (!name) continue;
    const q = params.map((x) => /^q=([0-9.]+)$/.exec(x)).find(Boolean);
    if (q && !(Number(q[1]) > 0)) continue;
    out.add(name);
  }
  return out;
}

/** The encoding to send `type` in for an Accept-Encoding header: 'br', 'gzip' or null. */
export function siteEncodingOf(acceptEncoding, type, size) {
  if (!TEXT.test(String(type || '')) || !(Number(size) > 1024)) return null;
  const a = takes(acceptEncoding);
  if (a.has('br')) return 'br';
  if (a.has('gzip')) return 'gzip';
  return null;
}

const making = new Map();   // key -> Promise<Buffer|null>
let queue = Promise.resolve();   // one compression at a time
const keep = (k, out) => {
  kept.set(k, out); keptBytes += out.length;
  while (keptBytes > SITE_COMPRESSED_KEPT_BYTES && kept.size > 1) { const [ok, ov] = kept.entries().next().value; kept.delete(ok); keptBytes -= ov.length; }
};
const hit = (k) => { const had = kept.get(k); if (had) { kept.delete(k); kept.set(k, had); } return had || null; };
/** The work for `k`, started once: read, the bytes held to `sha`, compressed in zlib's pool, kept. Resolves to the bytes or null. */
function make(k, abs, sha, enc, read) {
  if (making.has(k)) return making.get(k);
  const p = new Promise((resolve) => {
    queue = queue.then(() => new Promise((next) => {
      const fin = (out) => { making.delete(k); if (out) keep(k, out); resolve(out || null); next(); };
      read(abs, (err, raw) => {
        if (err || !raw) return fin(null);
        if (/^[0-9a-f]{64}$/.test(String(sha)) && createHash('sha256').update(raw).digest('hex') !== sha) return fin(null);
        const cb = (e, out) => fin(e ? null : out);
        if (enc === 'br') brotliCompress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, cb);
        else gzip(raw, { level: 9 }, cb);
      });
    }));
  });
  making.set(k, p);
  return p;
}

/** The file at `abs` (its sha256 `sha`) in encoding `enc` when it is made already; else null, and it is made behind (zlib's pool). */
export function siteCompressed(abs, sha, enc, { read = readFile, done = () => {} } = {}) {
  const k = `${sha}|${enc}`;
  const had = hit(k); if (had) return had;
  if (!making.has(k)) make(k, abs, sha, enc, read).then((out) => { if (out) done(k); });
  return null;
}

/** kanban #5194: the file at `abs` (its sha256 `sha`) in encoding `enc`, waited for when it is not made yet (at most `waitMs`); null when it
 * cannot be made in that time (the asker gets the plain file, and the work goes on behind for the next one). */
export async function compressedOf(abs, sha, enc, { read = readFile, waitMs = 8000 } = {}) {
  const k = `${sha}|${enc}`;
  const had = hit(k); if (had) return had;
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  try { return await Promise.race([make(k, abs, sha, enc, read), late]); } finally { clearTimeout(timer); }
}

/** kanban #5194: the entity tag of a content-addressed file (`hash`, 64 hex) an If-None-Match header names - its plain one or one of its
 * encodings ("<hash>", "<hash>-br", "<hash>-gzip", weak or not, as a cache in between may have made it) - or null. */
export function assetTagHeld(ifNoneMatch, hash) {
  for (const t of String(ifNoneMatch || '').split(',').slice(0, 32)) {
    const m = /^\s*(?:W\/)?"([0-9a-f]{64})(?:-(br|gzip))?"\s*$/.exec(t);
    if (m && m[1] === hash) return `"${m[1]}${m[2] ? `-${m[2]}` : ''}"`;
  }
  return null;
}
