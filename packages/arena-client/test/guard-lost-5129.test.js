// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5129 (WebKit on a phone, measured 2026-12-15 18:54Z on b9e live): back from a game at mseat1 to seat2's /site/?returned=, the guard had
// no kept configuration and served its red stop page "this browser has no verified release for this node - open it through the login page".
// The way back must never end there: a navigation the guard cannot check for want of a configuration goes through the login page this browser
// came from (arena.login.back, kept by the registrar), which checks the node again and hands the guard its list - automatically, at most once a
// minute (a second time the page says so and links it). And the lobby itself no longer asks the guard for daily.json on /site/ (not a file of the
// signed release): that stop sent every first landing once more through the login page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url), 'utf8');
const REG = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

function guard() {
  const caches = { open: async () => ({ match: async () => undefined, put: async () => {} }) };
  const told = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: async () => new Response('x'), Request, Response, Headers, URL, TextEncoder, TextDecoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON,
    module: { exports: null }, decodeURIComponent, atob, Set, Promise });
  vm.runInContext(SRC, ctx);
  return { sw: ctx.module.exports, told };
}
const req = (path, nav) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });

// the page's inline script run against a fake window: where does it send the tab?
function runPage(html, { back, last = 0, now = 1_000_000 }) {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'the page carries its way back');
  const ls = new Map(back === undefined ? [] : [['arena.login.back', back]]), ss = new Map(last ? [['arena.relogin.guard.at', String(last)]] : []);
  const went = [], shown = [];
  const el = { set hidden(v) { shown.push(!v); }, get hidden() { return true; } };
  const ctx = vm.createContext({ localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null) }, sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, v) },
    location: { replace: (u) => went.push(u) }, document: { getElementById: () => el }, Date: { now: () => now }, Number, String, RegExp, URL });
  vm.runInContext(m[1], ctx);
  return { went, shown, ss };
}

test('#5129 a navigation with no kept configuration goes back through the login page, not to a dead stop page', async () => {
  const { sw, told } = guard();
  const r = await sw.answer(req('index.html?returned=' + 'a'.repeat(64), true));
  const html = await r.text();
  assert.equal(r.headers.get('x-arena-sw'), 'relogin');
  assert.doesNotMatch(html, /<h1[^>]*>Stopped/);
  const back = 'https://arena-verify.github.io/login.html?net=testnet';
  const ran = runPage(html, { back });
  assert.deepEqual(ran.went, [back]);
  assert.ok(Number(ran.ss.get('arena.relogin.guard.at')) > 0);
  // the open pages are told as before (an open lobby tab goes the same way)
  assert.ok(told.some((x) => x.t === 'arena-sw-stop' && /no verified release/.test(x.why)));
});

test('#5129 at most once a minute, and never to an address that is not https', async () => {
  const { sw } = guard();
  const html = await (await sw.answer(req('', true))).text();
  const back = 'https://arena-verify.github.io/login.html?net=testnet';
  assert.deepEqual(runPage(html, { back, last: 1_000_000 - 30_000 }).went, []);
  assert.deepEqual(runPage(html, { back, last: 1_000_000 - 61_000 }).went, [back]);
  assert.deepEqual(runPage(html, { back: 'javascript:alert(1)' }).went, []);
  assert.deepEqual(runPage(html, { back: undefined }).went, []);
});

test('#5129 a file load with no configuration is still refused plainly (only a navigation is sent through the login page)', async () => {
  const { sw } = guard();
  const r = await sw.answer(req('arena-client.js', false));
  assert.equal(r.status, 409);
  assert.equal(r.headers.get('x-arena-sw'), 'stopped');
});

test('#5129 the lobby does not ask its node\'s guard for daily.json on /site/', () => {
  const at = PAGE.indexOf("fetch('daily.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))");
  assert.ok(at > 0);
  const before = PAGE.slice(at - 300, at);
  assert.match(before, /if \(!\/\^\\\/site\\\/\/\.test\(location\.pathname\)\)/);
});

// a WebKit that drops Cache Storage entries (the names stay) while no page of the origin is open, and an IndexedDB that keeps them
function fakeIdb() {
  const dbs = new Map();
  const req = () => ({ onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: undefined, error: null });
  const later = (f) => setTimeout(f, 0);
  const open = (name) => { const r = req(); later(() => { let fresh = false; if (!dbs.has(name)) { dbs.set(name, new Map()); fresh = true; } const stores = dbs.get(name);
    const db = { createObjectStore: (n) => { stores.set(n, new Map()); }, close: () => {},
      transaction: (n) => { const tx = { oncomplete: null, onerror: null, error: null }; const st = stores.get(n);
        tx.objectStore = () => ({ get: (k) => { const g = req(); later(() => { g.result = st.get(k); if (g.onsuccess) g.onsuccess(); later(() => tx.oncomplete && tx.oncomplete()); }); return g; },
          put: (v, k) => { st.set(k, v); later(() => tx.oncomplete && tx.oncomplete()); } });
        return tx; } };
    r.result = db; if (fresh && r.onupgradeneeded) r.onupgradeneeded(); if (r.onsuccess) r.onsuccess(); }); return r; };
  return { open, deleteDatabase: (name) => { const r = req(); later(() => { dbs.delete(name); if (r.onsuccess) r.onsuccess(); }); return r; }, dbs };
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
test('#5129 the configuration survives a WebKit that dropped the Cache Storage entry: read back from IndexedDB, files served', async () => {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); } }) };
  const indexedDB = fakeIdb();
  const files = { 'index.html': new TextEncoder().encode('<p>lobby</p>'), 'verify-sw.js': new TextEncoder().encode(SRC) };
  const list = ['arena-page-hashes/1', ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [] }, addEventListener: () => {} };
  const fetchFn = async (r) => { const u = new URL(typeof r === 'string' ? r : r.url); const b = files[u.pathname.slice(6) || 'index.html']; return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('no', { status: 404 }); };
  const ctx = vm.createContext({ self, caches, indexedDB, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, TextDecoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON,
    module: { exports: null }, decodeURIComponent, atob, Set, Promise, setTimeout });
  vm.runInContext(SRC, ctx);
  const sw = ctx.module.exports;
  const ok = await sw.configure({ list, selfHash: sha(files['verify-sw.js']) });
  assert.equal(ok.t, 'arena-sw-ready');
  store.clear();   // WebKit, 40 s with no page of the origin open
  const r = await sw.answer({ url: 'https://node.example/site/?returned=' + 'a'.repeat(64), mode: 'navigate', destination: 'document' }, { files: false });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-arena-sw'), /^verified/);
  assert.equal(await r.text(), '<p>lobby</p>');
  assert.ok(store.has('config'), 'the Cache entry is written back');
});

test('#5129 the registrar clears the kept configuration in both stores before a hand-over', () => {
  assert.match(REG, /const forget = \(\) => Promise\.all\(\[caches\.delete\('arena-verify-sw'\)[^\n]*indexedDB\.deleteDatabase\('arena-verify-sw'\)/);
  assert.match(REG, /const ready = \(handover \? forget\(\) : Promise\.resolve\(\)\)/);
  assert.match(REG, /try \{ await forget\(\); \} catch/);
});

test('#5129 a guard stop for daily.json never sends the lobby through the login page', () => {
  assert.match(PAGE, /m\.t === 'arena-sw-stop' && m\.path !== 'daily\.json' && \/does not list this file/);
});
