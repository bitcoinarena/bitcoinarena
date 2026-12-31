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
// THE GUARD WITH THE SIGNATURE REQUIRED (kanban #5231 turns it on): the same script with its one flag handed in as true
const strictSource = () => {
  const parts = SRC.toString().split('const SIGNED_REQUIRED = false;');
  assert.equal(parts.length, 2, 'the flag is on now: the strict case below reads the guard itself, and the case of today goes (kanban #5231)');
  return Buffer.from(parts.join('const SIGNED_REQUIRED = true;'));
};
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
function guard(net, { postAnswer = () => false, source = SRC } = {}) {
  const stores = new Map();
  const caches = { open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); const st = stores.get(name); return { match: async (k) => (st.has(k) ? new Response(st.get(k)) : undefined), put: async (k, r) => { st.set(k, await r.text()); } }; } };
  const told = [], posted = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    if (req.method === 'POST') { posted.push({ url: u.href, body: JSON.parse(await req.text()) }); const drop = postAnswer(u.href, posted.length); return drop ? new Response('{}', { status: 503 }) : new Response('{"ok":true}', { status: 201 }); }
    const rel = u.pathname.replace('/site/', '') || 'index.html';
    const f = net.get(rel);
    if (!f) return new Response('no', { status: 404 });
    const h = typeof f.header === 'function' ? f.header(u.pathname, f.bytes) : f.header;
    return new Response(f.bytes, { status: 200, headers: { 'content-type': 'text/javascript', ...(h ? { 'x-arena-served-file': h } : {}) } });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, module: { exports: null }, decodeURIComponent });
  vm.runInContext(source.toString(), ctx);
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

const NOT_SIGNED = [
  ['no header', null, /no signature of the node/],
  ['another key', (p, b) => headerFor(p, b, { secret: OTHER_SECRET }), /another key/],
  ['a forged signature', (p, b) => { const h = headerFor(p, b); return h.slice(0, -4) + (h.endsWith('0000') ? '1111' : '0000'); }, /does not stand/],
  ['signed over other bytes', (p) => headerFor(p, enc.encode('x=2')), /does not stand/],
  ['signed for another origin', (p, b) => headerFor(p, b, { origin: 'https://evil.example' }), /does not stand/],
  ['signed for another path', (_p, b) => headerFor('/site/index.html', b), /does not stand/],
  ['6 minutes old', (p, b) => headerFor(p, b, { timeMs: Date.now() - 6 * 60000 }), /5 minutes off/],
  ['6 minutes ahead', (p, b) => headerFor(p, b, { timeMs: Date.now() + 6 * 60000 }), /5 minutes off/],
];

test('#4894 with the signature required the guard refuses an unsigned answer, another key\'s, a forged one, one over other bytes and one more than 5 minutes off', async () => {
  const source = strictSource(), selfHash = sha(source);
  const files = { 'index.html': enc.encode('<p>app</p>'), 'a.js': enc.encode('x=1'), 'verify-sw.js': source };
  const net = new Map(Object.entries(files).map(([p, b]) => [p, { bytes: b, header: (path, bytes) => headerFor(path, bytes) }]));
  const { sw, told } = guard(net, { source });
  // the configuration needs the node's key
  await assert.rejects(sw.configure({ list: listOf(files), selfHash }), /named no node key/);
  await sw.configure({ list: listOf(files), selfHash, node: NODE, releaseId: RELEASE });
  const ok = await sw.answer(req('a.js'), { files: false });
  assert.equal(ok.status, 200, await ok.clone().text()); assert.equal(await ok.text(), 'x=1');
  for (const [what, header, why] of NOT_SIGNED) {
    net.set('a.js', { bytes: files['a.js'], header });
    const r = await sw.answer(req('a.js', true), { files: false });
    assert.equal(r.status, 409, what); assert.equal(r.headers.get('x-arena-sw'), 'stopped', what);
    assert.match(await r.text(), why, what);
  }
  assert.ok(told.some((m) => m.t === 'arena-sw-stop' && /did not sign/.test(m.why)));
  assert.equal((await sw.evidence()).length, 0, 'nothing unsigned is evidence');
});

// TODAY (kanban #4914): not every seat signs its files yet, so the guard serves a file without a good signature on its hash alone - it is the
// signed release's file, byte for byte. Changed bytes are stopped all the same; without a signature they are no evidence against the node. This
// case goes red when the flag is turned on (kanban #5231) and goes then.
test('#4894 today the guard serves a file without a good signature on its hash alone, and stops changed bytes', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'a.js': enc.encode('x=1'), 'verify-sw.js': SRC }, evil = enc.encode('steal()');
  const net = new Map(Object.entries(files).map(([p, b]) => [p, { bytes: b, header: (path, bytes) => headerFor(path, bytes) }]));
  const { sw } = guard(net);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC) });   // no node key is asked for yet
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, releaseId: RELEASE });
  for (const [what, header] of NOT_SIGNED) {
    net.set('a.js', { bytes: files['a.js'], header });
    const r = await sw.answer(req('a.js'), { files: false });
    assert.equal(r.status, 200, what); assert.equal(await r.text(), 'x=1', what);
    net.set('a.js', { bytes: evil, header });
    const changed = await sw.answer(req('a.js', true), { files: false });
    assert.equal(changed.status, 409, `${what}: changed bytes served`); assert.equal(changed.headers.get('x-arena-sw'), 'stopped', what);
  }
  assert.equal((await sw.evidence()).length, 0, 'no evidence without a signature');
});

test('#4894 a signed answer whose bytes the list does not name: stopped, the tuple kept and reported at once to the other seats, again while they drop it; the stop page says so and hands it back', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'a.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const evil = enc.encode('steal()');
  const net = new Map(Object.entries(files).map(([p, b]) => [p, { bytes: b, header: (path, bytes) => headerFor(path, bytes) }]));
  net.set('a.js', { bytes: evil, header: (path, bytes) => headerFor(path, bytes) });
  // both seats drop the first two tries
  const { sw, told, posted } = guard(net, { postAnswer: (_u, n) => n <= 4 });
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, releaseId: RELEASE, sums: 'SUMS', sigs: 'SIGS', back: 'https://login.example/login.html',
    seats: ['https://seat1.example', 'https://seat2.example', 'https://node.example', 'http://plain.example'] });
  const waits = []; let sending = null;
  const r = await sw.answer(req('a.js', true), { files: false, sleep: async (ms) => { waits.push(ms); }, onReport: (p) => { sending = p; } });
  assert.equal(r.status, 409);
  const page = await r.text();
  assert.match(page, /This node sent a changed file\. We stopped it and reported it\. Please choose another node\./);
  const link = /href="([^"]+)"/.exec(page)[1].replace(/&amp;/g, '&');
  assert.ok(link.startsWith('https://login.example/login.html#arena-evidence='), 'the stop page hands the evidence back to the login page');
  const handed = JSON.parse(decodeURIComponent(link.split('#arena-evidence=')[1]));
  assert.equal(await sending, 2, 'held by both seats in the end');
  assert.deepEqual(waits, [1000, 2000], 'tried again with backoff while the seats dropped it');
  const kept = await sw.evidence();
  assert.equal(kept.length, 1);
  const t = kept[0].tuple;
  assert.equal(handed.tuple.sig, t.sig); assert.equal(handed.payTo, undefined, 'no payout target');
  assert.deepEqual({ node: t.node, origin: t.origin, path: t.path, bodyHash: t.bodyHash, releaseId: t.releaseId }, { node: NODE, origin: 'https://node.example', path: '/site/a.js', bodyHash: sha(evil), releaseId: RELEASE });
  const st = servedFileStands(`v1 ${t.node} ${t.releaseId} ${t.timeMs} ${t.sig}`, { origin: t.origin, path: t.path, bodyHash: t.bodyHash, node: NODE, verify: (s, m, k) => schnorr.verify(s, m, k) });
  assert.equal(st.ok, true, st.why);
  assert.equal(kept[0].sums, 'SUMS'); assert.match(kept[0].pageHashes, /^arena-page-hashes\/1/);
  assert.ok(told.some((m) => m.t === 'arena-sw-evidence' && m.tuple.sig === t.sig));
  assert.ok(told.some((m) => m.t === 'arena-sw-evidence-reported' && m.by.length === 2));
  assert.deepEqual([...new Set(posted.map((p) => p.url))].sort(), ['https://seat1.example/served-file-proof', 'https://seat2.example/served-file-proof'], 'never to the node itself');
  assert.equal(posted[0].body.tuple.sig, t.sig);
});
