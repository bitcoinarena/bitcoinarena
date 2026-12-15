// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121b (the owner's iPhone 2026-12-15 17:25 local, "This page's code did not load on this device"): the node's guard kept the file list
// of the sign-in; after a page swap every new file was refused until the login page ran again, and a reload never runs it. The guard now reads
// its node's signed release again on a miss and takes it only under the release keys the login page configured; the lobby goes back through the
// login page when the guard still stops a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const LOGIN = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const REG = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const MARK = '18cfd38c879ae352ceec8144e5c9afc26ce04427e223614b7922a42274314887';

function guard(net) {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); } }) };
  const told = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    const k = u.pathname.startsWith('/site/') ? (u.pathname.slice(6) || 'index.html') : u.pathname;
    const b = net.get(k);
    return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/plain' } }) : new Response('no', { status: 404 });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, TextDecoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON,
    module: { exports: null }, decodeURIComponent, atob, Set, Promise });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });
async function release(files, key, { mark = MARK } = {}) {
  const list = enc.encode(listOf(files));
  const sums = enc.encode(`${sha(list)}  PAGE-SHA256SUMS\n${mark}  TESTNET-DEV-BUILD\n`);
  const sig = Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, sums)).toString('base64');
  const pub = Buffer.from(await webcrypto.subtle.exportKey('raw', key.publicKey)).toString('hex');
  return { list, sums, sigs: enc.encode(`${pub} ${sig}\n`), pub };
}

test('#5121b a page swap: the guard takes the node\'s newer release under the configured key and serves the new files', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const v1 = { 'index.html': enc.encode('<p>b6</p>'), 'arena-client.js': enc.encode('x=6'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(v1));
  const { sw, told } = guard(net);
  const r1 = await release(v1, key);
  await sw.configure({ list: listOf(v1), selfHash: sha(SRC), trust: { keys: [r1.pub], threshold: 1, devMark: MARK } });
  assert.equal((await sw.answer(req('arena-client.js'))).status, 200);
  // the swap: new files, a new signed release at the node
  const v2 = { 'index.html': enc.encode('<p>b7</p>'), 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': SRC };
  const r2 = await release(v2, key);
  for (const [k, b] of Object.entries(v2)) net.set(k, b);
  net.set('/release/sums', r2.sums); net.set('/release/sums.sigs', r2.sigs); net.set('/release/page-hashes', r2.list);
  const a = await sw.answer(req('arena-client.js'), { files: false });
  assert.equal(a.status, 200, await a.clone().text());
  assert.equal(await a.text(), 'x=7');
  assert.ok(told.some((m) => m.t === 'arena-sw-refreshed'));
  const b = await sw.answer(req('index.html', true), { files: false });
  assert.equal(await b.text(), '<p>b7</p>', 'the kept list is the new one now');
});

test('#5121b no newer release is taken without the configured key, without the mark, or naming another guard', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const other = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const v1 = { 'arena-client.js': enc.encode('x=6'), 'verify-sw.js': SRC };
  const v2 = { 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': SRC };
  const cases = [
    ['another key signed it', async () => release(v2, other)],
    ['no testnet mark', async () => release(v2, key, { mark: '00'.repeat(32) })],
    ['another guard', async () => release({ 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': enc.encode('evil guard') }, key)],
  ];
  for (const [label, make] of cases) {
    const net = new Map(Object.entries(v1));
    const { sw } = guard(net);
    const r1 = await release(v1, key);
    await sw.configure({ list: listOf(v1), selfHash: sha(SRC), trust: { keys: [r1.pub], threshold: 1, devMark: MARK } });
    const r2 = await make();
    net.set('arena-client.js', enc.encode('x=7'));
    net.set('/release/sums', r2.sums); net.set('/release/sums.sigs', r2.sigs); net.set('/release/page-hashes', r2.list);
    assert.equal((await sw.answer(req('arena-client.js'), { files: false })).status, 409, label);
  }
  // and a guard configured with no keys (an older login page) refreshes nothing
  const net = new Map(Object.entries(v1));
  const { sw } = guard(net);
  await sw.configure({ list: listOf(v1), selfHash: sha(SRC) });
  net.set('arena-client.js', enc.encode('x=7'));
  assert.equal((await sw.answer(req('arena-client.js'), { files: false })).status, 409);
});

test('#5121b the login page hands its keys to the guard; the lobby goes back through the login page on a guard stop or missing code', () => {
  assert.match(LOGIN, /const trust = \{ keys: \[\.\.\.p\.keys\], threshold: p\.threshold, \.\.\.\(testBuild \? \{ devMark: TESTNET_DEV\.mark \} : \{\}\) \};/);
  assert.match(LOGIN, /\.\.\.\(c\.trust \? \{ trust: c\.trust \} : \{\}\),/);
  assert.match(REG, /\.\.\.\(c\.trust && typeof c\.trust === 'object' \? \{ trust: c\.trust \} : \{\}\)/);
  assert.match(PAGE, /window\.ARENA_RELOGIN = \(why\) => \{/);
  assert.match(PAGE, /m\.t === 'arena-sw-stop' && m\.path !== 'daily\.json' && \/does not list this file\|are not the signed ones\|no verified release\//);
  assert.match(PAGE, /if \(window\.ARENA_RELOGIN && window\.ARENA_RELOGIN\('arena-client\.js did not load'\)\)/);
});

test('#5121b the registrar never waits silently: limits on the guard, a stale guard dropped and the current one registered once more', () => {
  assert.match(REG, /const within = \(p, ms, v\) => Promise\.race/);
  assert.match(REG, /\}\), 5000, \{ t: 'arena-sw-refused', why: 'the guard did not answer within 5 s' \}\);/);
  assert.match(REG, /let reg = await within\(first, 10000, null\);/);
  assert.match(REG, /navigator\.serviceWorker\.getRegistrations\(\), 5000, \[\]\)\) await within\(r\.unregister\(\), 5000\)/);
  assert.match(REG, /return tries\(navigator\.serviceWorker\.register\('verify-sw\.js'/);
});
