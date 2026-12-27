// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7438: after a page swap a browser still holds the files of the page before under their old names, and the guard (unchanged) with the
// new list stops the page over them. The page build writes each changed file's version into every place that asks for it. Here the real guard
// runs against a browser cache that holds the old files: a reload of an open tab, a visit from a bookmark, and the way through the login page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { versionNames } from '../../../tools/release/page-versions.mjs';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const hex = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (b) => createHash('sha256').update(b).digest('base64');
const B = (s) => Buffer.from(s, 'utf8');
const ORIGIN = 'https://node.example';

const inlineOf = (v) => `fetch('lock.wasm'); import('./lock.js'); // ${v}`;
/** A small page like ours: index.html and a sub page, a client, a lock client with its wasm, a script that loads the client by a base address. */
function pageOf(v) {
  const files = new Map([
    ['arena-client.js', B(`window.client='${v}';`)],
    ['lock.wasm', B(`wasm ${v}`)],
    ['lock.js', B(`new URL('lock.wasm', import.meta.url); // ${v}`)],
    ['forum/forum.js', B("load(ARENA + 'arena-client.js');")],   // the same in both pages
    ['same.js', B('same();')],
  ]);
  files.set('index.html', B(`<script>${inlineOf(v)}</script><script src="arena-client.js"></script><script src="same.js"></script>`));
  files.set('forum/index.html', B(`<script src="forum.js" integrity="sha256-${b64(files.get('forum/forum.js'))}"></script><script src="../arena-client.js"></script>`));
  files.set('verify.html', B(`<script>list(["arena-client.js", "${v}"])</script>`));
  files.set('verify-sw.js', SRC);
  return files;
}
const OLD = pageOf('old'), NEW = pageOf('new');
const liveOf = (files) => new Map([...files].map(([f, b]) => [f, hex(b)]));

test('#7438 every place that asks for a changed file carries its version; the pinned tags follow; nothing else changes', () => {
  const made = versionNames(NEW, liveOf(OLD));
  const t = (f) => made.files.get(f).toString('utf8'), v = (f) => hex(made.files.get(f)).slice(0, 16);
  assert.ok(t('index.html').includes(`fetch('lock.wasm?v=${v('lock.wasm')}')`));
  assert.ok(t('index.html').includes(`import('./lock.js?v=${v('lock.js')}')`));
  assert.ok(t('index.html').includes(`src="arena-client.js?v=${v('arena-client.js')}"`));
  assert.ok(t('lock.js').includes(`new URL('lock.wasm?v=${v('lock.wasm')}', import.meta.url)`));
  assert.ok(t('forum/forum.js').includes(`'arena-client.js?v=${v('arena-client.js')}'`), 'behind a base address');
  assert.ok(t('forum/index.html').includes(`src="forum.js?v=${v('forum/forum.js')}" integrity="sha256-${b64(made.files.get('forum/forum.js'))}"`), 'a file that changes for it is versioned too, and pinned as it now is');
  assert.ok(t('forum/index.html').includes(`src="../arena-client.js?v=${v('arena-client.js')}"`));
  assert.ok(t('index.html').includes('src="same.js"'));
  for (const f of ['verify.html', 'verify-sw.js', 'same.js', 'arena-client.js', 'lock.wasm']) assert.ok(made.files.get(f).equals(NEW.get(f)), `${f} stays`);
  const inline = /<script>([\s\S]*?)<\/script>/.exec(t('index.html'))[1];
  assert.ok(made.swaps.some(([o, n]) => o === b64(inlineOf('new')) && n === b64(inline)), 'the inline script\'s new hash is handed to the policy');
});

test('#7438 names that go in a circle, and a changed file asked for without quotes, stop the build', () => {
  const circle = new Map([['a.js', B("import('./b.js') // new")], ['b.js', B("import('./a.js') // new")]]);
  assert.throws(() => versionNames(circle, new Map([['a.js', '0'.repeat(64)], ['b.js', '1'.repeat(64)]])), /go in a circle/);
  const bare = new Map([['index.html', B('<script src=a.js></script>')], ['a.js', B('new')]]);
  assert.throws(() => versionNames(bare, new Map([['a.js', '0'.repeat(64)], ['index.html', '1'.repeat(64)]])), /without its version/);
});

/** The names a browser asks for when it runs this page: from the documents and from the scripts they load. */
function asked(files) {
  const out = [];
  const from = (file, re) => { for (const m of files.get(file).toString('utf8').matchAll(re)) out.push(new URL(m[1], `${ORIGIN}/site/${file}`).href); };
  from('index.html', /(?:src=|fetch\(|import\()\s*["']([^"']+)["']/g);
  from('forum/index.html', /src=["']([^"']+)["']/g);
  for (const u of [...out]) if (/\/lock\.js(\?|$)/.test(u)) for (const m of files.get('lock.js').toString('utf8').matchAll(/new URL\('([^']+)'/g)) out.push(new URL(m[1], u).href);
  out.push(`${ORIGIN}/site/${/'(arena-client\.js[^']*)'/.exec(files.get('forum/forum.js').toString('utf8'))[1]}`);
  return [...new Set(out)];
}

/** The real guard over a browser whose cache holds the old page's files under their old names; the node serves `page`. Documents are held by a
 * browser for 5 minutes at most: `docs` true is within them. */
async function browser(page, { docs = false } = {}) {
  const held = new Map([...OLD].filter(([f]) => f !== 'verify-sw.js' && (docs || !f.endsWith('.html'))).map(([f, b]) => [`${ORIGIN}/site/${f}`, b]));
  if (docs) held.set(`${ORIGIN}/site/`, OLD.get('index.html'));
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pub = Buffer.from(await webcrypto.subtle.exportKey('raw', key.publicKey)).toString('hex');
  const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...[...files].map(([p, b]) => `${hex(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
  const list = listOf(page), sums = `${hex(B(list))}  PAGE-SHA256SUMS\n`;
  const sigs = `${pub} ${Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, B(sums))).toString('base64')}\n`;
  const fetch = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    if (u.pathname === '/release/sums') return new Response(sums);
    if (u.pathname === '/release/sums.sigs') return new Response(sigs);
    if (u.pathname === '/release/page-hashes') return new Response(list);
    if (req.cache !== 'no-store' && held.has(u.href)) return new Response(held.get(u.href));   // the browser's cache: by the whole address
    const b = page.get(u.pathname.replace('/site/', '') || 'index.html');   // the node: by the path, the query is not looked at
    return b ? new Response(b) : new Response('no', { status: 404 });
  };
  const stores = new Map();
  const caches = { open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); const st = stores.get(name); return { match: async (k) => (st.has(k) ? new Response(st.get(k)) : undefined), put: async (k, r) => { st.set(k, Buffer.from(await r.arrayBuffer())); } }; } };
  const self = { ARENA_SW_TEST: true, location: { href: `${ORIGIN}/site/verify-sw.js`, origin: ORIGIN }, registration: { scope: `${ORIGIN}/site/` }, clients: { matchAll: async () => [] }, addEventListener: () => {} };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch, Request, Response, Headers, URL, TextEncoder, TextDecoder, atob, module: { exports: null }, decodeURIComponent });
  vm.runInContext(SRC.toString(), ctx);
  const sw = ctx.module.exports;
  const configure = (files) => sw.configure({ list: listOf(files), selfHash: hex(SRC), trust: { keys: [pub], threshold: 1 } });
  const get = async (url, nav = false) => (await sw.answer({ url, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' }, { fetcher: fetch })).status;
  return { configure, get, held };
}

const WAYS = {
  // the guard still holds the old list and reads the new release itself when the document no longer fits (an open tab reloaded, a bookmark)
  'a reload of an open tab': OLD, 'a visit from a bookmark': OLD,
  // the login page hands the new list before the first file is asked for
  'the way through the login page': null,
};
for (const [way, had] of Object.entries(WAYS)) {
  test(`#7438 ${way}: old files in the browser's cache, the new list - every file of the page is served`, async () => {
    const page = versionNames(NEW, liveOf(OLD)).files;
    const b = await browser(page);
    await b.configure(had || page);
    assert.equal(await b.get(`${ORIGIN}/site/${way === 'a reload of an open tab' ? 'index.html' : ''}`, true), 200, 'the document');
    assert.equal(await b.get(`${ORIGIN}/site/forum/index.html`, true), 200);
    for (const url of asked(page)) assert.equal(await b.get(url), 200, url);
  });
}

test('#7438 what stays: within the 5 minutes a browser holds a document, the new list stops at the old one; a reload after them serves', async () => {
  const page = versionNames(NEW, liveOf(OLD)).files;
  const within = await browser(page, { docs: true });
  await within.configure(page);
  assert.equal(await within.get(`${ORIGIN}/site/`, true), 409);
  within.held.delete(`${ORIGIN}/site/`);   // five minutes on
  assert.equal(await within.get(`${ORIGIN}/site/`, true), 200);
  // with the old list still kept, the held old page is served whole, under its own names
  const before = await browser(page, { docs: true });
  await before.configure(OLD);
  for (const url of [`${ORIGIN}/site/`, `${ORIGIN}/site/arena-client.js`, `${ORIGIN}/site/lock.js`, `${ORIGIN}/site/lock.wasm`]) assert.equal(await before.get(url, url.endsWith('/site/')), 200, url);
});

test('#7438 without the versions the same browser is stopped over an old file (the fault)', async () => {
  const b = await browser(NEW);
  await b.configure(NEW);
  assert.equal(await b.get(`${ORIGIN}/site/arena-client.js`), 409);
});
