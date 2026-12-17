// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5194: a seat sends its text files brotli or gzip (Content-Encoding). The guard (src/arena-ui/verify-sw.js) hashes what fetch()
// hands it - under the Fetch standard that is the DECODED body - so a compressed answer of the signed bytes is served, and a compressed
// answer of other bytes is still stopped. Proven over a real HTTP connection with the platform's fetch, not a stand-in Response.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader } from '../../arena-protocol/src/served-file.js';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 9));
const NODE = Buffer.from(schnorr.getPublicKey(NODE_SECRET)).toString('hex');

/** A node at 127.0.0.1 serving /site/<path> from `net` (path -> bytes), compressed as the asker takes it, signed over the file's own bytes. */
async function nodeServer(net) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname.replace('/site/', '')) || 'index.html';
    const b = net.get(path);
    if (!b) { res.writeHead(404); return res.end('no'); }
    const ae = String(req.headers['accept-encoding'] || '');
    const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
    const wire = enc === 'br' ? brotliCompressSync(b) : enc === 'gzip' ? gzipSync(b) : b;
    seen.push({ path, enc, wire: wire.length, plain: b.length });
    res.writeHead(200, { 'content-type': 'text/javascript', 'content-length': wire.length, ...(enc ? { 'content-encoding': enc } : {}), vary: 'accept-encoding',
      'x-arena-served-file': servedFileHeader({ origin: origin(), path: `/site/${path}`, bodyHash: Buffer.from(sha(b), 'hex'), releaseId: Buffer.alloc(32, 1),
        timeMs: Date.now(), nodeKey: schnorr.getPublicKey(NODE_SECRET), sign: (d) => schnorr.sign(d, NODE_SECRET) }) });
    res.end(wire);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = () => `http://127.0.0.1:${srv.address().port}`;
  return { origin: origin(), seen, close: () => new Promise((r) => srv.close(r)) };
}

/** The guard in a worker scope at `origin`/site/, its network the platform's own fetch. */
function guard(origin, acceptEncoding) {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, Buffer.from(await r.arrayBuffer())); } }) };
  const self = { ARENA_SW_TEST: true, location: { href: `${origin}/site/verify-sw.js`, origin }, registration: { scope: `${origin}/site/` },
    clients: { matchAll: async () => [] }, addEventListener: () => {} };
  // the worker's fetch with the encodings a browser asks for (a browser sets Accept-Encoding itself and decodes before the body is read)
  const net = (req) => { const r = new Request(req); r.headers.set('accept-encoding', acceptEncoding); return fetch(r); };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: net, Request, Response, Headers, URL, TextEncoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON, module: { exports: null }, decodeURIComponent, setTimeout });
  vm.runInContext(SRC.toString(), ctx);
  return ctx.module.exports;
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';

for (const enc of ['br', 'gzip']) {
  test(`#5194 guard: a ${enc} answer of the signed bytes is served (the decoded body is hashed); a ${enc} answer of other bytes is stopped`, async () => {
    const big = Buffer.from(Array.from({ length: 6000 }, (_, i) => `export const k${i} = ${i * 31 % 977};`).join('\n'));
    const files = { 'arena-client.js': big, 'verify-sw.js': SRC };
    const net = new Map(Object.entries(files));
    const n = await nodeServer(net);
    try {
      const sw = guard(n.origin, enc === 'br' ? 'gzip, deflate, br, zstd' : 'gzip');
      const ok = await sw.configure({ list: listOf(files), release: 'test', selfHash: sha(SRC), node: NODE });
      assert.equal(ok.t, 'arena-sw-ready');
      const a = await sw.answer({ url: `${n.origin}/site/arena-client.js`, mode: 'cors', destination: 'script' }, { files: false });
      const sent = n.seen.find((x) => x.path === 'arena-client.js');
      assert.equal(sent.enc, enc, 'the node really sent it compressed');
      assert.ok(sent.wire < sent.plain / 3, `on the wire ${sent.wire} of ${sent.plain}`);
      assert.equal(a.status, 200, await a.clone().text().catch(() => ''));
      assert.equal(a.headers.get('x-arena-sw'), 'verified');
      assert.equal(sha(Buffer.from(await a.arrayBuffer())), sha(big), 'the page gets the file\'s own bytes');
      // other bytes, compressed the same way: still stopped
      net.set('arena-client.js', Buffer.concat([big, Buffer.from('\n// changed')]));
      const b = await sw.answer({ url: `${n.origin}/site/arena-client.js`, mode: 'cors', destination: 'script' }, { files: false, onReport: () => {} });
      assert.equal(b.status, 409); assert.equal(b.headers.get('x-arena-sw'), 'stopped');
    } finally { await n.close(); }
  });
}
