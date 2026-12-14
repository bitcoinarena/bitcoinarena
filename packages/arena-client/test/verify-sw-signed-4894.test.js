// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO SIGNATURE, NO BYTES (kanban #4894, spec ruling 14786 point 2): the node-origin guard (src/arena-ui/verify-sw.js) serves a /site/ file only
// with the node's x-arena-served-file signature by the key the login page named, over this origin, the path, the bytes, the release id and a
// time at most 5 minutes off; a signed answer the list does not name is kept as evidence and posted to the census seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto, randomBytes } from 'node:crypto';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedFileHeader, servedFileDigest, servedFileStands } from '../../arena-protocol/src/served-file.js';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const hex = (b) => Buffer.from(b).toString('hex');
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 5));
const NODE = hex(schnorr.getPublicKey(NODE_SECRET));
const OTHER_SECRET = Uint8Array.from(Buffer.alloc(32, 6));
const RELEASE = 'ee'.repeat(32);

function headerFor(path, bytes, { secret = NODE_SECRET, timeMs = Date.now(), origin = 'https://node.example', releaseId = RELEASE } = {}) {
  return servedFileHeader({ origin, path, bodyHash: Buffer.from(sha(bytes), 'hex'), releaseId: Buffer.from(releaseId, 'hex'), timeMs, nodeKey: schnorr.getPublicKey(secret), sign: (d) => schnorr.sign(d, secret) });
}
/** The guard at https://node.example/site/; `net` path -> { bytes, header } (header: a function of (path, bytes), or null for none). */
function guard(net) {
  const stores = new Map();
  const caches = { open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); const st = stores.get(name); return { match: async (k) => (st.has(k) ? new Response(st.get(k)) : undefined), put: async (k, r) => { st.set(k, await r.text()); } }; } };
  const told = [], posted = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    if (req.method === 'POST') { posted.push({ url: u.href, body: JSON.parse(await req.text()) }); return new Response('{}', { status: 200 }); }
    const rel = u.pathname.replace('/site/', '') || 'index.html';
    const f = net.get(rel);
    if (!f) return new Response('no', { status: 404 });
    const h = typeof f.header === 'function' ? f.header(u.pathname, f.bytes) : f.header;
    return new Response(f.bytes, { status: 200, headers: { 'content-type': 'text/javascript', ...(h ? { 'x-arena-served-file': h } : {}) } });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, module: { exports: null }, decodeURIComponent });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told, posted, fetchFn };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });

test('#4894 the guard\'s BIP-340 check agrees with @noble on good, forged and odd signatures', async () => {
  const { sw } = guard(new Map());
  for (let i = 0; i < 6; i++) {
    const secret = randomBytes(32), msg = randomBytes(32), key = schnorr.getPublicKey(secret), sig = schnorr.sign(msg, secret);
    assert.equal(await sw.schnorrVerify(sig, msg, key), true, `vector ${i}`);
    const bad = Uint8Array.from(sig); bad[63] ^= 1;
    assert.equal(await sw.schnorrVerify(bad, msg, key), schnorr.verify(bad, msg, key));
    assert.equal(await sw.schnorrVerify(sig, randomBytes(32), key), false);
    assert.equal(await sw.schnorrVerify(sig, msg, schnorr.getPublicKey(randomBytes(32))), false);
  }
  // the guard's digest is served-file.js's, byte for byte
  const o = { origin: 'https://node.example', path: '/site/a.js', bodyHash: 'ab'.repeat(32), releaseId: RELEASE, timeMs: 1_800_000_000_123 };
  assert.equal(hex(await sw.servedFileDigest(o)), hex(servedFileDigest({ ...o, bodyHash: Buffer.from(o.bodyHash, 'hex'), releaseId: Buffer.from(RELEASE, 'hex') })));
});

test('#4894 the guard refuses an unsigned answer, another key\'s, a forged one, one over other bytes and one more than 5 minutes off', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'a.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files).map(([p, b]) => [p, { bytes: b, header: (path, bytes) => headerFor(path, bytes) }]));
  const { sw, told } = guard(net);
  // the configuration needs the node's key
  await assert.rejects(sw.configure({ list: listOf(files), selfHash: sha(SRC) }), /named no node key/);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, releaseId: RELEASE });
  const ok = await sw.answer(req('a.js'), { files: false });
  assert.equal(ok.status, 200, await ok.clone().text()); assert.equal(await ok.text(), 'x=1');
  const cases = [
    ['no header', null, /no signature of the node/],
    ['another key', (p, b) => headerFor(p, b, { secret: OTHER_SECRET }), /another key/],
    ['a forged signature', (p, b) => { const h = headerFor(p, b); return h.slice(0, -4) + (h.endsWith('0000') ? '1111' : '0000'); }, /does not stand/],
    ['signed over other bytes', (p) => headerFor(p, enc.encode('x=2')), /does not stand/],
    ['signed for another origin', (p, b) => headerFor(p, b, { origin: 'https://evil.example' }), /does not stand/],
    ['signed for another path', (_p, b) => headerFor('/site/index.html', b), /does not stand/],
    ['6 minutes old', (p, b) => headerFor(p, b, { timeMs: Date.now() - 6 * 60000 }), /5 minutes off/],
    ['6 minutes ahead', (p, b) => headerFor(p, b, { timeMs: Date.now() + 6 * 60000 }), /5 minutes off/],
  ];
  for (const [what, header, why] of cases) {
    net.set('a.js', { bytes: files['a.js'], header });
    const r = await sw.answer(req('a.js', true), { files: false });
    assert.equal(r.status, 409, what); assert.equal(r.headers.get('x-arena-sw'), 'stopped', what);
    assert.match(await r.text(), why, what);
  }
  assert.ok(told.some((m) => m.t === 'arena-sw-stop' && /did not sign/.test(m.why)));
  assert.equal((await sw.evidence()).length, 0, 'nothing unsigned is evidence');
});

test('#4894 a signed answer whose bytes the list does not name: stopped, the signed tuple kept, told and posted to the census seats', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'a.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const evil = enc.encode('steal()');
  const net = new Map(Object.entries(files).map(([p, b]) => [p, { bytes: b, header: (path, bytes) => headerFor(path, bytes) }]));
  net.set('a.js', { bytes: evil, header: (path, bytes) => headerFor(path, bytes) });
  const { sw, told, posted } = guard(net);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, releaseId: RELEASE, sums: 'SUMS', sigs: 'SIGS', payTo: '5120' + 'aa'.repeat(32),
    seats: ['https://seat1.example', 'https://seat2.example', 'https://node.example', 'http://plain.example'] });
  const r = await sw.answer(req('a.js'), { files: false });
  assert.equal(r.status, 409); assert.match(await r.text(), /kept as evidence/);
  const kept = await sw.evidence();
  assert.equal(kept.length, 1);
  const t = kept[0].tuple;
  assert.deepEqual({ node: t.node, origin: t.origin, path: t.path, bodyHash: t.bodyHash, releaseId: t.releaseId }, { node: NODE, origin: 'https://node.example', path: '/site/a.js', bodyHash: sha(evil), releaseId: RELEASE });
  // the tuple alone stands under the node's key (what a judge reads)
  const st = servedFileStands(`v1 ${t.node} ${t.releaseId} ${t.timeMs} ${t.sig}`, { origin: t.origin, path: t.path, bodyHash: t.bodyHash, node: NODE, verify: (s, m, k) => schnorr.verify(s, m, k) });
  assert.equal(st.ok, true, st.why);
  assert.equal(kept[0].sums, 'SUMS'); assert.equal(kept[0].sigs, 'SIGS'); assert.equal(kept[0].payTo, '5120' + 'aa'.repeat(32)); assert.match(kept[0].pageHashes, /^arena-page-hashes\/1/);
  assert.ok(told.some((m) => m.t === 'arena-sw-evidence' && m.tuple.sig === t.sig));
  assert.deepEqual(posted.map((p) => p.url).sort(), ['https://seat1.example/served-file-proof', 'https://seat2.example/served-file-proof'], 'posted to the other https seats, never to the node itself');
  assert.equal(posted[0].body.tuple.sig, t.sig);
  // the same answer again: one entry
  await sw.answer(req('a.js'), { files: false });
  assert.equal((await sw.evidence()).length, 2, 'a new signature (new time) is a new tuple');
});
