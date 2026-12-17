// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4531: a seat sent its 3.5 MB arena-client.js uncompressed; /site/ text files go brotli or gzip, made behind the first ask, off the
// seat's thread; the decoded bytes are the file's own (the guard's hash).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { siteEncodingOf, siteCompressed } from '../src/site-compress.js';

test('#4531 which encoding: brotli, else gzip, for text above 1 KiB; images and small files as they are', () => {
  assert.equal(siteEncodingOf('gzip, deflate, br, zstd', 'application/javascript', 3554566), 'br');
  assert.equal(siteEncodingOf('gzip', 'text/html; charset=utf-8', 50000), 'gzip');
  assert.equal(siteEncodingOf('', 'application/javascript', 50000), null);
  assert.equal(siteEncodingOf('br', 'image/png', 50000), null);
  assert.equal(siteEncodingOf('br', 'application/javascript', 100), null);
});

test('#4531 the first ask is plain and starts the work behind; the next gets the compressed bytes, which decode to the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-compress-'));
  const abs = join(dir, 'a.js'); const raw = Buffer.from('const x = 1;\n'.repeat(5000)); writeFileSync(abs, raw);
  // kanban #5194: the bytes read are compressed only when they are the file's hash - the file's own sha256 here (was a stand-in)
  const H = createHash('sha256').update(raw).digest('hex');
  let made = null; const ready = new Promise((r) => { made = r; });
  assert.equal(siteCompressed(abs, H, 'br', { done: made }), null, 'not made yet: plain');
  await ready;
  const br = siteCompressed(abs, H, 'br');
  assert.ok(br && br.length < raw.length / 10);
  assert.deepEqual(brotliDecompressSync(br), readFileSync(abs));
  let g = null; const r2 = new Promise((r) => { g = r; });
  siteCompressed(abs, H, 'gzip', { done: g }); await r2;
  assert.deepEqual(gunzipSync(siteCompressed(abs, H, 'gzip')), raw);
});

test('#4531 the seat answers /site/ with the compressed bytes and says so', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /const enc = siteEncodingOf\(req\.headers\['accept-encoding'\], f\.type, f\.size\);/);
  assert.match(src, /\.\.\.\(packed \? \{ 'content-encoding': enc \} : \{\}\), vary: 'accept-encoding'/);
  assert.match(src, /if \(packed\) return res\.end\(packed\);/);
});
