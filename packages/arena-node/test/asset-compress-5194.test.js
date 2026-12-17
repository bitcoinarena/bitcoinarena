// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5194: a seat served the hosted client library (/asset/<sha256>, 3,357,089 bytes) with no content-encoding - 4.1 s of a first play
// at a hoster. A text asset now goes brotli or gzip when the asker takes it, already on the first ask (an asset is cached a year by its
// address, so a plain first answer is the one a browser keeps), with Vary and a per-encoding tag; a browser holding it gets 304. What a
// browser or a fetching seat hands on is the decoded body - the file's own bytes, the hash the seat signs and the client's integrity names.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { packageOf } from '../src/plugin-package.js';
import { withAssetsFrom } from '../src/plugin-assets.js';
import { hostedPlugins } from '../src/plugins.js';
import { siteEncodingOf, compressedOf, assetTagHeld } from '../src/site-compress.js';
import { servedStands, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

// a hosted game whose client loads one big script (a library bundle, ~600 KB of text) and one small one by hash
function bigGame() {
  const dir = mkdtempSync(join(tmpdir(), 'asset-5194-'));
  const lines = []; for (let i = 0; i < 12000; i++) lines.push(`export const v${i} = { id: ${i}, name: "entry-${i % 97}", w: ${(i * 7919) % 1000} };`);
  const big = Buffer.from(lines.join('\n'));
  const small = Buffer.from('const x = 1;');
  const hBig = sha(big), hSmall = sha(small);
  const client = Buffer.from(`<!doctype html><title>5194</title><script src="/asset/${hBig}"></script><script src="/asset/${hSmall}"></script>`);
  writeFileSync(join(dir, 'big.js'), big); writeFileSync(join(dir, 'small.js'), small); writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'asset-5194', core, clients: [fromHex(sha(client))] });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: [{ url: pathToFileURL(join(dir, 'big.js')).href, type: 'js' }, { url: pathToFileURL(join(dir, 'small.js')).href, type: 'js' }] };
  return { reg, big, small, hBig, hSmall, gameId: toHex(g.gameId) };
}

// a raw ask (node:http decodes nothing): status, headers and the bytes as they came over the wire
const raw = (port, path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const q = http.request({ host: '127.0.0.1', port, path, method, headers }, (r) => {
    const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
  });
  q.on('error', reject); q.end();
});

test('#5194 which encoding: q=0 refuses one; a tag held names the asset in any of its encodings, weak or not', () => {
  assert.equal(siteEncodingOf('gzip, deflate, br, zstd', 'text/javascript; charset=utf-8', 3357089), 'br');
  assert.equal(siteEncodingOf('br;q=0, gzip', 'text/javascript', 50000), 'gzip');
  assert.equal(siteEncodingOf('br;q=0, gzip;q=0', 'text/javascript', 50000), null);
  assert.equal(siteEncodingOf('gzip;q=0.5', 'application/wasm', 50000), 'gzip');
  const h = 'ab'.repeat(32);
  assert.equal(assetTagHeld(`"${h}"`, h), `"${h}"`);
  assert.equal(assetTagHeld(`W/"${h}-br"`, h), `"${h}-br"`);
  assert.equal(assetTagHeld(`"${'cd'.repeat(32)}", "${h}-gzip"`, h), `"${h}-gzip"`);
  assert.equal(assetTagHeld(`"${'cd'.repeat(32)}"`, h), null);
  assert.equal(assetTagHeld('*', h), null);
  assert.equal(assetTagHeld(undefined, h), null);
});

test('#5194 compressedOf: waited for on the first ask, made once, never kept for bytes that are not the hash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-5194-c-'));
  const abs = join(dir, 'a.js'); const body = Buffer.from('let y = 2;\n'.repeat(8000)); writeFileSync(abs, body);
  let reads = 0; const read = (p, cb) => { reads++; import('node:fs').then((fs) => fs.readFile(p, cb)); };
  const [a, b] = await Promise.all([compressedOf(abs, sha(body), 'br', { read }), compressedOf(abs, sha(body), 'br', { read })]);
  assert.ok(a && a.length < body.length / 10, 'the first ask gets the compressed bytes');
  assert.equal(a, b); assert.equal(reads, 1, 'two asks at once share one compression');
  assert.deepEqual(brotliDecompressSync(a), body);
  assert.equal(await compressedOf(abs, sha(body), 'br', { read }), a); assert.equal(reads, 1, 'kept');
  writeFileSync(abs, Buffer.from('let y = 3;\n'.repeat(8000)));
  assert.equal(await compressedOf(abs, sha(Buffer.from('other')), 'gzip'), null, 'the bytes read are not the hash: nothing made');
});

test('#5194 a seat serves /asset compressed from the first ask, signed over the decoded bytes; fetch, a fetching seat and a 304 see the file', async () => {
  const h = bigGame();
  const a = await serve(openStore(), { plugins: [h.reg], port: 0 });
  try {
    const A = `http://127.0.0.1:${a.port}`;
    const node = fromHex((await (await fetch(`${A}/release/running`)).json()).node);
    // plain: no encoding asked, the file as it is (the size before)
    const p = await raw(a.port, `/asset/${h.hBig}`);
    assert.equal(p.status, 200); assert.equal(p.headers['content-encoding'], undefined);
    assert.equal(p.body.length, h.big.length); assert.equal(Number(p.headers['content-length']), h.big.length);
    assert.equal(p.headers.etag, `"${h.hBig}"`); assert.equal(p.headers.vary, 'accept-encoding');
    // brotli, on the FIRST ask for it: smaller on the wire, decodes to the file, the seat's signature over the file's hash
    const br = await raw(a.port, `/asset/${h.hBig}`, { 'accept-encoding': 'gzip, deflate, br, zstd' });
    assert.equal(br.status, 200);
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.headers.vary, 'accept-encoding');
    assert.equal(br.headers.etag, `"${h.hBig}-br"`);
    assert.match(br.headers['cache-control'], /immutable/);
    assert.equal(Number(br.headers['content-length']), br.body.length);
    assert.ok(br.body.length < h.big.length / 4, `brotli ${br.body.length} of ${h.big.length}`);
    assert.deepEqual(brotliDecompressSync(br.body), h.big);
    assert.equal(servedStands(br.headers[SERVED_HEADER], { kind: SERVED_KIND.ASSET, subject: fromHex(h.hBig), bodyHash: fromHex(sha(brotliDecompressSync(br.body))), node,
      verify: (s, d, k) => schnorr.verify(s, d, k) }).ok, true);
    console.log(`#5194 measured: plain ${p.body.length} B, br ${br.body.length} B`);
    const gz = await raw(a.port, `/asset/${h.hBig}`, { 'accept-encoding': 'gzip' });
    assert.equal(gz.headers['content-encoding'], 'gzip'); assert.equal(gz.headers.etag, `"${h.hBig}-gzip"`);
    assert.deepEqual(gunzipSync(gz.body), h.big);
    // HEAD says what GET sends
    const hd = await raw(a.port, `/asset/${h.hBig}`, { 'accept-encoding': 'br' }, 'HEAD');
    assert.equal(hd.headers['content-encoding'], 'br'); assert.equal(Number(hd.headers['content-length']), br.body.length);
    // a small file goes as it is
    assert.equal((await raw(a.port, `/asset/${h.hSmall}`, { 'accept-encoding': 'br' })).headers['content-encoding'], undefined);
    // a browser holding it (any encoding, a weakened tag too) gets 304 and no body
    const nm = await raw(a.port, `/asset/${h.hBig}`, { 'accept-encoding': 'br', 'if-none-match': `W/"${h.hBig}-br"` });
    assert.equal(nm.status, 304); assert.equal(nm.body.length, 0); assert.equal(nm.headers.etag, `"${h.hBig}-br"`);
    assert.equal((await raw(a.port, `/asset/${h.hBig}`, { 'if-none-match': `"${h.hSmall}"` })).status, 200, 'another file\'s tag is no match');
    // fetch (the Fetch standard, as a browser): the decoded bytes, whose hash is the file's
    const f = await fetch(`${A}/asset/${h.hBig}`, { headers: { 'accept-encoding': 'br' } });
    assert.equal(f.headers.get('content-encoding'), 'br');
    assert.equal(sha(Buffer.from(await f.arrayBuffer())), h.hBig);
    // a seat installing the game fetches every asset and holds each to its hash and size: the compressed answer passes
    const pkg = await withAssetsFrom({ ...packageOf(hostedPlugins([h.reg]).get(h.gameId), { v2: true }) }, A).catch((e) => e);
    if (pkg instanceof Error) throw pkg;
    if (Array.isArray(pkg.assets)) for (const x of pkg.assets) assert.equal(sha(Buffer.from(x.body, 'base64')), x.hash);
  } finally { await a.close(); }
});
