// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE'S /site/ FILES COMPRESSED (kanban #4531, the owner 2026-12-12: "verifying files" and the move to the node too slow; measured: a
// seat sent arena-client.js as 3,554,566 bytes, no content-encoding - "no-transform" keeps the tunnel from compressing - where GitHub Pages
// sends the same file gzipped in 1,119,408). A text file the asker takes brotli or gzip for is sent compressed, made once per file hash and
// kept (at most SITE_COMPRESSED_KEPT_BYTES of compressed bytes). The bytes the browser hands the page are the file's own - the guard and the
// login page hash those, so nothing about the check changes. Binary files that are compressed already (png, webp, brotli .unityweb) go as they are.
// THE COMPRESSING NEVER ON THE SEAT'S THREAD (kanban #4784): made in zlib's thread pool behind the first ask, which is answered plain.
// AND BEFORE ANYBODY ASKS (kanban #5986, measured on testnet4 seats 2026-12-23 after a restart: 18 game scripts of the day's grid, 16.7 MB plain where 4.4 MB
// are packed - the first player at each seat got them plain): packAhead makes what players load now, one file at a time, soon after the start and for every new version.
import { brotliCompress, gzip, constants } from 'node:zlib';
import { readFile } from 'node:fs';

export const SITE_COMPRESSED_KEPT_BYTES = 64 * 1024 * 1024;
const TEXT = /^(text\/|application\/(javascript|json|xml|wasm)|image\/svg)/;
const kept = new Map();   // `${sha}|${enc}` -> Buffer
let keptBytes = 0;

/** The encoding to send `type` in for an Accept-Encoding header: 'br', 'gzip' or null. */
export function siteEncodingOf(acceptEncoding, type, size) {
  if (!TEXT.test(String(type || '')) || !(Number(size) > 1024)) return null;
  const a = String(acceptEncoding || '').toLowerCase();
  if (/\bbr\b/.test(a)) return 'br';
  if (/\bgzip\b/.test(a)) return 'gzip';
  return null;
}

const making = new Set();
/** The file at `abs` (its sha256 `sha`) in encoding `enc` when it is made already; else null, and it is made behind (zlib's pool). */
export function siteCompressed(abs, sha, enc, { read = readFile, done = () => {} } = {}) {
  const k = `${sha}|${enc}`;
  const had = kept.get(k); if (had) { kept.delete(k); kept.set(k, had); return had; }
  if (making.has(k)) return null;
  making.add(k);
  read(abs, (err, raw) => {
    if (err) { making.delete(k); return; }
    const fin = (e, out) => {
      making.delete(k);
      if (e || !out) return;
      kept.set(k, out); keptBytes += out.length;
      while (keptBytes > SITE_COMPRESSED_KEPT_BYTES && kept.size > 1) { const [ok, ov] = kept.entries().next().value; kept.delete(ok); keptBytes -= ov.length; }
      done(k);
    };
    if (enc === 'br') brotliCompress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, fin);
    else gzip(raw, { level: 9 }, fin);
  });
  return null;
}

/**
 * Makes the packed copies of the files players load now, before they ask: `wanted()` yields { abs, sha, type, size } (null: none), read again every `everyMs` - a new grid's
 * game or a new page is made too, and what is wanted stays kept. One file at a time, in zlib's thread pool; between two files the seat's loop has `gapMs`.
 * @returns {{ stop: () => void, first: Promise<number> }} `first`: the files made in the first pass
 */
export function packAhead({ wanted, afterMs = 5000, everyMs = 60000, gapMs = 100, enc = 'br', read = readFile, log = () => {} }) {
  let stopped = false, timer = null, said = '', tell; const first = new Promise((ok) => { tell = ok; });
  const wait = (ms) => new Promise((ok) => { const t = setTimeout(ok, ms); if (t.unref) t.unref(); });
  const pass = async () => {
    let made = 0;
    try {
      for (const f of wanted()) {
        if (stopped) return;
        const e = f && siteEncodingOf(enc, f.type, f.size);
        if (!e || siteCompressed(f.abs, f.sha, e, { read })) continue;
        const k = `${f.sha}|${e}`; while (making.has(k) && !stopped) await wait(50);
        if (kept.has(k)) made += 1;
        await wait(gapMs);
      }
      if (made) log(`[site] ${made} file(s) players load now are packed ahead of the first ask`);
    } catch (e) { const why = String((e && e.message) || e); if (why !== said) log(`[site] packing ahead stopped: ${why} - tried again`); said = why; }
    tell(made); if (!stopped) { timer = setTimeout(pass, everyMs); if (timer.unref) timer.unref(); }
  };
  timer = setTimeout(pass, afterMs); if (timer.unref) timer.unref();
  return { stop: () => { stopped = true; clearTimeout(timer); }, first };
}
