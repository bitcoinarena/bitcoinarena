// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5208: a node that does not answer (a network error, a 5xx) is not a tampering node - the guard shows a calm "this node does not
// answer - choose another node" page with the login page's link, never the red "not in its signed release" page; that stays for other bytes.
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
    if (net.fail === 'network') throw new TypeError('Failed to fetch');
    if (net.fail) return new Response('bad gateway', { status: net.fail });
    const b = net.get(u.pathname.replace('/site/', '') || 'index.html');
    return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'", 'x-arena-served-file': signedHeader(`/site/${u.pathname.replace('/site/', '') || 'index.html'}`, b) } }) : new Response('no', { status: 404 });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON, module: { exports: null }, decodeURIComponent });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told, fetchFn, caches };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });

test('#5208 guard: no answer or a 5xx gives the "does not answer" page with the login link; other bytes still get the red page', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'arena-client.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw, told } = guard(net);
  await sw.configure({ list: listOf(files), release: '2026.2.0-rc.5', selfHash: sha(SRC), node: NODE, back: 'https://login.example/verify.html' });
  for (const fail of [502, 503, 500, 404, 'network']) {
    net.fail = fail;
    const nav = await sw.answer(req('index.html', true), { files: false });
    assert.equal(nav.status, 503, String(fail)); assert.equal(nav.headers.get('x-arena-sw'), 'unreachable', String(fail));
    const html = await nav.text();
    assert.match(html, /This node does not answer/, String(fail));
    assert.match(html, /choose another node/, String(fail));
    assert.match(html, /href="https:\/\/login\.example\/verify\.html"/, String(fail));
    assert.doesNotMatch(html, /not in its signed|Stopped|changed file|slashed/, `${fail}: no tampering claim`);
    assert.match(html, fail === 'network' ? /the node did not answer \(Failed to fetch\)/ : new RegExp(`the node answered ${fail}`), String(fail));
    const file = await sw.answer(req('arena-client.js'), { files: false });
    assert.equal(file.status, 503); assert.equal(file.headers.get('x-arena-sw'), 'unreachable');
  }
  const t = told.filter((m) => m.t === 'arena-sw-stop');
  assert.ok(t.length && t.every((m) => m.down === true), 'the open pages are told it is down');
  // the lobby asks for a new sign-in only for integrity stops (index.html), never for these texts
  assert.ok(t.every((m) => !/does not list this file|are not the signed ones|no verified release/.test(m.why)));
  // the node answers again: served
  net.fail = 0;
  const ok = await sw.answer(req('index.html', true), { files: false });
  assert.equal(ok.status, 200); assert.equal(await ok.text(), '<p>app</p>');
  // other bytes are still the red page
  net.set('index.html', enc.encode('<p>evil</p>'));
  const red = await sw.answer(req('index.html', true), { files: false, sleep: async () => {} });
  assert.equal(red.status, 409); assert.equal(red.headers.get('x-arena-sw'), 'stopped'); assert.match(await red.text(), /not in its signed Bitcoin Arena release/);
});

test('#5208 guard: without a kept login page the down page still says what to do, and escapes the reason', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw } = guard(net);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE });
  net.fail = 502;
  const html = await (await sw.answer(req('index.html', true), { files: false })).text();
  assert.match(html, /Go back to the login page and choose another node/);
  assert.doesNotMatch(html, /<script/);
  const page = await sw.downPage('<b>x</b>', 'a"b', 'https://login.example/?a=1&b="2"').text();
  assert.match(page, /&lt;b&gt;x&lt;\/b&gt;/); assert.match(page, /a&quot;b/); assert.match(page, /href="https:\/\/login\.example\/\?a=1&amp;b=&quot;2&quot;"/);
});

test('#5208 guard: a node that answers with a wrong file gets the tampering page, signed or not - never the "does not answer" page', async () => {
  const files = { 'index.html': enc.encode('<p>app</p>'), 'arena-client.js': enc.encode('x=1'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(files));
  const { sw, told, fetchFn } = guard(net);
  await sw.configure({ list: listOf(files), selfHash: sha(SRC), node: NODE, back: 'https://login.example/verify.html' });
  net.set('index.html', enc.encode('<p>evil</p>'));
  net.set('arena-client.js', enc.encode('x=2'));
  // the same wrong bytes without the node's signature
  const unsigned = async (r) => { const x = await fetchFn(r); const h = new Headers(x.headers); h.delete('x-arena-served-file'); return new Response(await x.arrayBuffer(), { status: x.status, headers: h }); };
  for (const [what, fetcher] of [['signed', fetchFn], ['unsigned', unsigned]]) {
    const opts = { files: false, fetcher, sleep: async () => {} };
    const nav = await sw.answer(req('index.html', true), opts);
    assert.equal(nav.status, 409, what); assert.equal(nav.headers.get('x-arena-sw'), 'stopped', what);
    const html = await nav.text();
    assert.match(html, /not in its signed Bitcoin Arena release/, what);
    assert.doesNotMatch(html, /This node does not answer/, what);
    const file = await sw.answer(req('arena-client.js'), opts);
    assert.equal(file.status, 409, what); assert.equal(file.headers.get('x-arena-sw'), 'stopped', what);
  }
  const unlisted = await sw.answer(req('other.html', true), { files: false });
  assert.equal(unlisted.status, 409); assert.match(await unlisted.text(), /not in its signed Bitcoin Arena release/);
  const t = told.filter((m) => m.t === 'arena-sw-stop');
  assert.ok(t.length >= 5 && t.every((m) => !m.down), 'no wrong file is told as a node that is down');
});
