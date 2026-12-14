// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4568 regression (from the a20 audit test wf20-d0-update-client-1): the login page reads a node's release files only up to a bound.
// wf1489 a20 d0-update-client 1 (update/release angle, find-only): the login page (verify-page.js checkPick) downloads a picked node's
// release files - the signed sums, the page-hashes list and every listed app file - with get(), which reads each answer WHOLE (no byte
// limit). For an app file the signed list even names its exact size, yet the page keeps reading whatever the node (acting as release
// host) sends for up to 60 s per file, 8 files at a time. One hostile node (or any host a ?node= link / bootstrap hint names) streams
// endless bytes and the player's tab buffers them all.
// SAFE BEHAVIOUR: a release file is never read past the size its signed line names (plus a small margin), and the small release
// metadata (sums, page-hashes) is read only up to a bound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as V from '../src/verify-page.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader } from '../../arena-protocol/src/served-file.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const MIB = 1048576;
// kanban #4894: the node signs each page file it serves (the login page refuses an unsigned one)
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 3));
const NODE = hex(schnorr.getPublicKey(NODE_SECRET));
const signedHeaders = (path, b, sums) => ({ 'x-arena-served-file': servedFileHeader({ origin: 'http://127.0.0.1:9', path, bodyHash: Buffer.from(sha(b), 'hex'), releaseId: Buffer.from(sha(sums), 'hex'),
  timeMs: Date.now(), nodeKey: schnorr.getPublicKey(NODE_SECRET), sign: (d) => schnorr.sign(d, NODE_SECRET) }) });

function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const p = { name: 'wf20 publisher', genesis: { threshold: 2, keys: raw }, sources: [] };
  return { p, id: pubs.publisherId(p.genesis), sigs: (b) => keys.slice(0, 2).map((k, i) => `${raw[i]} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n' };
}

// a body of `total` bytes, pulled 1 MiB at a time; `pulled.n` counts what the reader took
function endless(total, pulled) {
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= total) { c.close(); return; }
      const n = Math.min(MIB, total - sent); sent += n; pulled.n += n;
      c.enqueue(new Uint8Array(n));
    },
  }, { highWaterMark: 0 });
}

function node({ hugeFile = false, hugeSums = false } = {}) {
  const P = publisher();
  const files = { 'index.html': Buffer.from('<html>i</html>'), 'arena-client.js': Buffer.from('c()') };
  const hashes = Buffer.from(['arena-page-hashes/1', "csp default-src 'self'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n');
  const bundle = sha(hashes);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n`);
  const pulled = { n: 0 };
  const fetcher = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/release/sums') return hugeSums ? new Response(endless(64 * MIB, pulled)) : new Response(sums);
    if (u.pathname === '/release/sums.sigs') return new Response(P.sigs(sums));
    if (u.pathname === '/release/page-hashes') return new Response(hashes);
    if (u.pathname.startsWith('/release/pointer')) return new Response('', { status: 404 });
    if (u.pathname === `/app/${bundle}/arena-client.js` && hugeFile) return new Response(endless(64 * MIB, pulled));
    for (const [p, b] of Object.entries(files)) if (u.pathname === `/app/${bundle}/${p}`) return new Response(b, { headers: signedHeaders(u.pathname, b, sums) });
    return new Response('', { status: 404 });
  };
  return { P, fetcher, pulled };
}

async function withPage(fetcher, P, fn) {
  const store = new Map();
  const oldFetch = globalThis.fetch;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.fetch = fetcher;
  try { await V.trustPublishers([P.p]); return await fn(); } finally { globalThis.fetch = oldFetch; Reflect.deleteProperty(globalThis, 'localStorage'); }
}

test('wf20-d0-1: checkPick never reads a release file past the size its signed line names', async () => {
  const n = node({ hugeFile: true });
  const r = await withPage(n.fetcher, n.P, () => V.checkPick({ endpoint: 'http://127.0.0.1:9', node: NODE }, { localOk: true }));
  assert.equal(r.ok, false, 'the oversized file is refused');
  assert.equal(r.path, 'arena-client.js');
  // the signed list names 3 bytes for arena-client.js: reading 64 MiB of it is the node's choice, not the page's
  assert.ok(n.pulled.n <= 1 * MIB, `the page read ${n.pulled.n} bytes (${(n.pulled.n / MIB).toFixed(0)} MiB) of a file the signed list says is 3 bytes`);
});

test('wf20-d0-1: checkPick (light, as every listed node is checked) reads the release sums only up to a bound', async () => {
  const n = node({ hugeSums: true });
  const r = await withPage(n.fetcher, n.P, () => V.checkPick({ endpoint: 'http://127.0.0.1:9' }, { localOk: true, light: true }));
  assert.equal(r.ok, false);
  assert.ok(n.pulled.n <= 4 * MIB, `the page read ${n.pulled.n} bytes (${(n.pulled.n / MIB).toFixed(0)} MiB) of one node's /release/sums`);
});
