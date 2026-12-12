// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE-ORIGIN GUARD (kanban #4531, owner 2026-12-11: "Inhalte der Node pruefen, die wir weiterleiten ... alles ueber ein unsichtbares
// iframe pruefen, bevor die eigentliche Weiterleitung passiert"): a service worker a node serves at /site/verify-sw.js (a line of the signed
// PAGE-SHA256SUMS like every file of the page). The login page, before it sends the player to https://<node>/site/, has the node's
// verify-sw.html register it and hands it the signed list (and this script's own sha256, which the login page checked against that list).
// From then on every response of /site/ is hashed here and served only when it is the file the list names; anything else - a file the list
// does not name, other bytes - is not served: a navigation gets a red stop page, a file load fails and the open pages are told.
// A new version of this script is installed only if its bytes hash to the sha256 the login page gave (a node cannot swap the guard).
// It loads nothing and keeps its state in one Cache Storage entry. No secret passes through it.
'use strict';
const ARENA_SW = (() => {
  const STORE = 'arena-verify-sw', KEY = 'config', FILES = 'arena-verify-files';   // kanban #4531: the verified files, by sha256
  const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
  const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
  /** PAGE-SHA256SUMS (arena-page-hashes/1) -> { path: { sha256, size } }; throws on anything else. */
  const parseList = (text) => {
    const lines = String(text).split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    if (lines[0] !== 'arena-page-hashes/1') throw new Error('not a PAGE-SHA256SUMS');
    const files = {};
    for (const l of lines.slice(1)) {
      if (/^(csp|csp-legacy|entry) /.test(l)) continue;
      const m = /^([0-9a-f]{64}) {2}(\d+) {2}(.+)$/.exec(l); if (!m) throw new Error('not a PAGE-SHA256SUMS line');
      files[m[3]] = { sha256: m[1], size: Number(m[2]) };
    }
    return files;
  };
  const load = async () => { try { const c = await caches.open(STORE); const r = await c.match(KEY); return r ? await r.json() : null; } catch { return null; } };
  const save = async (cfg) => { const c = await caches.open(STORE); await c.put(KEY, new Response(JSON.stringify(cfg), { headers: { 'content-type': 'application/json' } })); };
  const scopePath = () => new URL(self.registration ? self.registration.scope : self.location.href).pathname.replace(/[^/]*$/, '');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const stopPage = (why, path) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stopped</title>`
    + `<body style="margin:0;background:#2a0b0b;color:#fff;font:16px/1.5 system-ui,sans-serif"><div style="max-width:560px;margin:40px auto;padding:24px;border:2px solid #ff6b5e;border-radius:16px;background:#3a1212">`
    + `<h1 style="margin:0 0 8px;color:#ff6b5e">Stopped</h1><p>This node served a file that is not in its signed Bitcoin Arena release, so this page does not run it.</p>`
    + `<p style="opacity:.8">${esc(why)}${path ? ` - <code>${esc(path)}</code>` : ''}</p><p>Go back to the login page and choose another node.</p></div></body>`,
    { status: 409, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-arena-sw': 'stopped' } });
  const tell = async (msg) => { try { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg); } catch { /* none open */ } };
  /** The answer for one request of the scope: { response } served, or stopped. `fetcher` the network. */
  const answer = async (request, { fetcher = fetch, config = null, files = true } = {}) => {
    const url = new URL(request.url), base = scopePath();
    const rel = decodeURIComponent(url.pathname.slice(base.length)) || 'index.html';
    const nav = request.mode === 'navigate' || request.destination === 'document';
    const stop = async (why) => { await tell({ t: 'arena-sw-stop', path: rel, why }); return nav ? stopPage(why, rel) : new Response(`stopped: ${why}`, { status: 409, headers: { 'x-arena-sw': 'stopped' } }); };
    const cfg = config || await load();
    if (!cfg || !cfg.files) return stop('this browser has no verified release for this node - open it through the login page');
    const want = cfg.files[rel];
    if (!want) return stop('the signed release does not list this file');
    // A FILE VERIFIED BEFORE IS SERVED FROM THIS BROWSER (kanban #4531, measured on seat 2's /site/: a reload took 3.4-5.7 s to the page's
    // DOMContentLoaded - every file fetched again with no-cache and hashed): kept by its sha256 in Cache Storage, and hashed again before it
    // is served (a page of this origin outside the guard could have written the cache); a miss or other bytes go to the node as before
    const store = files && typeof caches !== 'undefined' ? await caches.open(FILES).catch(() => null) : null;
    const key = `${base}__sha256/${want.sha256}`;
    let bytes = null, r = null;
    if (store) { try { const hit = await store.match(key); if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength === want.size && await sha256(b) === want.sha256) { bytes = b; r = hit; } } } catch { bytes = null; } }
    const fromCache = !!bytes;
    if (!bytes) {
      try { r = await fetcher(new Request(url.href, { method: 'GET', credentials: 'omit', cache: 'default', redirect: 'error' })); } catch (e) { return stop(`the node did not answer (${(e && e.message) || e})`); }
      if (!r.ok) return stop(`the node answered ${r.status}`);
      bytes = await r.arrayBuffer();
      const got = await sha256(bytes);
      if (bytes.byteLength !== want.size || got !== want.sha256) return stop(`its bytes are not the signed ones (sha256 ${got.slice(0, 16)}…, the release says ${want.sha256.slice(0, 16)}…)`);
    }
    const h = new Headers(); for (const k of ['content-type', 'content-security-policy', 'x-content-type-options']) { const v = r.headers.get(k); if (v) h.set(k, v); }
    h.set('x-arena-sw', fromCache ? 'verified-kept' : 'verified'); h.set('cache-control', 'no-store');
    if (store && !fromCache) { try { await store.put(key, new Response(bytes.slice(0), { status: 200, headers: h })); } catch { /* not kept: served all the same */ } }
    return new Response(bytes, { status: 200, headers: h });
  };
  /** The login page's configuration (through verify-sw.html): the signed list, the release, this script's sha256. */
  const configure = async (msg) => {
    const files = parseList(msg.list);
    if (!/^[0-9a-f]{64}$/.test(String(msg.selfHash))) throw new Error('no sha256 for the guard itself');
    const mine = await ownHash();
    if (mine !== msg.selfHash) throw new Error(`this guard's bytes are not the ones the login page checked (${mine.slice(0, 16)}…)`);
    if (!files['verify-sw.js'] || files['verify-sw.js'].sha256 !== msg.selfHash) throw new Error('the signed list does not name this guard');
    const cfg = { files, release: String(msg.release || ''), bundle: String(msg.bundle || ''), selfHash: msg.selfHash, atMs: Date.now() };
    await save(cfg);
    return { t: 'arena-sw-ready', files: Object.keys(files).length, release: cfg.release, bundle: cfg.bundle, selfHash: mine };
  };
  const ownHash = async () => sha256(await (await fetch(self.location.href, { cache: 'no-store', credentials: 'omit' })).arrayBuffer());
  /** A new version installs only if its bytes are the ones the login page last named (or none was named yet). */
  const installCheck = async () => { const cfg = await load(); if (!cfg) return true; const h = await ownHash(); if (h !== cfg.selfHash) { await tell({ t: 'arena-sw-stop', path: 'verify-sw.js', why: 'a changed guard was refused' }); throw new Error('changed guard refused'); } return true; };
  return { parseList, answer, configure, installCheck, scopePath, stopPage };
})();
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function' && !self.ARENA_SW_TEST) {
  self.addEventListener('install', (e) => e.waitUntil(ARENA_SW.installCheck().then(() => self.skipWaiting())));
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith(ARENA_SW.scopePath()) || e.request.method !== 'GET') return;
    if (url.pathname.endsWith('/verify-sw.js') || url.pathname.endsWith('/verify-sw.html')) return;   // the guard and its registrar: checked by the login page
    e.respondWith(ARENA_SW.answer(e.request));
  });
  self.addEventListener('message', (e) => {
    if (!e.data || e.data.t !== 'arena-sw-config') return;
    const port = e.ports && e.ports[0];
    ARENA_SW.configure(e.data).then((r) => port && port.postMessage(r), (err) => port && port.postMessage({ t: 'arena-sw-refused', why: String((err && err.message) || err) }));
  });
}
if (typeof module !== 'undefined') module.exports = ARENA_SW;
