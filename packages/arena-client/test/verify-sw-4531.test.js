// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4531: the node-origin guard (src/arena-ui/verify-sw.js) serves a /site/ file only when its bytes are the signed list's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader } from '../../arena-protocol/src/served-file.js';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
// kanban #4894: the node signs every /site/ answer (x-arena-served-file); the guard serves nothing unsigned
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 5));
const NODE = Buffer.from(schnorr.getPublicKey(NODE_SECRET)).toString('hex');
const signedHeader = (path, bytes) => servedFileHeader({ origin: 'https://node.example', path, bodyHash: Buffer.from(sha(bytes), 'hex'), releaseId: Buffer.alloc(32, 1),
  timeMs: Date.now(), nodeKey: schnorr.getPublicKey(NODE_SECRET), sign: (d) => schnorr.sign(d, NODE_SECRET) });

/** The guard in a fake worker scope at https://node.example/site/; `net` path -> bytes the "node" serves. */
function guard(net) {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); } }) };
  const told = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    const b = net.get(u.pathname.replace('/site/', '') || 'index.html');
    return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'", 'x-arena-served-file': signedHeader(`/site/${u.pathname.replace('/site/', '') || 'index.html'}`, b) } }) : new Response('no', { status: 404 });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON, module: { exports: null }, decodeURIComponent });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told, fetchFn, caches };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });

test('#4531 guard: configured by the signed list, serves the signed bytes; other bytes, unlisted files and an unconfigured browser are stopped', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'arena-client.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw, told } = guard(net);
  // before any configuration nothing is served
  // (kanban #5129: a navigation gets no node file but the way through the login page; a file load is refused)
  const none = await sw.answer(req('index.html', true));
  assert.equal(none.headers.get('x-arena-sw'), 'relogin'); assert.match(await none.text(), /Open it through the login page/);
  assert.equal((await sw.answer(req('index.html'))).status, 409);
  // a configuration that names another guard is refused
  await assert.rejects(sw.configure({ list: listOf(files), selfHash: sha(enc.encode('other')), node: NODE }), /not the ones the login page checked/);
  const ok = await sw.configure({ list: listOf(files), release: '2026.2.0-rc.5', selfHash: sha(SRC), node: NODE });
  assert.equal(ok.t, 'arena-sw-ready'); assert.equal(ok.files, 3);
  const a = await sw.answer(req('', true));   // the directory itself is index.html
  assert.equal(a.status, 200); assert.equal(a.headers.get('x-arena-sw'), 'verified'); assert.equal(await a.text(), '<p>app</p>');
  assert.equal(a.headers.get('content-security-policy'), "default-src 'none'", 'the node\'s policy kept');
  // the node changes a file: stopped, a navigation gets the red page, the open pages are told
  net.set('arena-client.js', enc.encode('x=2'));
  const b = await sw.answer(req('arena-client.js'));
  assert.equal(b.status, 409); assert.equal(b.headers.get('x-arena-sw'), 'stopped');
  // kanban #4531: a file verified before is served from this browser's copy (hashed again) - the node's other bytes never reach the page
  net.set('index.html', enc.encode('<p>evil</p>'));
  const c = await sw.answer(req('index.html', true));
  assert.equal(c.status, 200); assert.equal(c.headers.get('x-arena-sw'), 'verified-kept'); assert.equal(await c.text(), '<p>app</p>');
  // and one not kept yet is stopped as before
  const c2 = await sw.answer(req('index.html', true), { files: false });
  assert.equal(c2.status, 409); assert.match(await c2.text(), /not in its signed Bitcoin Arena release/);
  assert.ok(told.some((m) => m.t === 'arena-sw-stop' && m.path === 'arena-client.js'));
  // a file the list does not name
  net.set('extra.js', enc.encode('y'));
  assert.equal((await sw.answer(req('extra.js'))).status, 409);
});

test('#4531 guard: a changed guard script is not installed', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw } = guard(net);
  assert.equal(await sw.installCheck(), true, 'first install: nothing named yet');
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE });
  assert.equal(await sw.installCheck(), true, 'the same bytes');
  net.set('verify-sw.js', Buffer.concat([SRC, enc.encode('\n// changed')]));
  await assert.rejects(sw.installCheck(), /changed guard refused/);
});

test('#4531 guard: a kept copy is served without the network, and a tampered copy is refetched', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const g = guard(net);
  let asked = 0; const counting = async (r) => { asked++; return g.fetchFn(r); };
  await g.sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE });
  const a = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(a.headers.get('x-arena-sw'), 'verified'); assert.equal(asked, 1);
  const b = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(b.headers.get('x-arena-sw'), 'verified-kept'); assert.equal(asked, 1, 'no network for a kept file');
  // another page of this origin writes other bytes under the file's key: hashed, refused, fetched again from the node
  const cache = await g.caches.open('arena-verify-files');
  await cache.put(`/site/__sha256/${sha(files['index.html'])}`, new Response('<p>poison</p>'));
  const c = await g.sw.answer(req('index.html', true), { fetcher: counting });
  assert.equal(await c.text(), '<p>app</p>'); assert.equal(asked, 2);
});
