// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4644 (wf1489 a20 d1-pat-client-1): the login page's no-frame redirect (verify-page.js goNodeSite) once checked the guard and its
// registrar only at the node's /app/<bundle>/ and then used the node's /site/verify-sw.html, whose bytes it never read, trusting its
// 'arena-sw-ready'. A hostile node served the signed bytes on /app/ and its own page on /site/. Since kanban #4708 (fa82a51af7) the page
// holds both copies (/app/ and /site/, where the browser loads them) to the signed list and moves only to the registrar it checked; no
// message from a node page is taken as proof. This test keeps it so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { handoverSecrets, handoverWallet } from '../src/verify-pocket.js';
import * as W from '../src/sync-wallet.js';

const SRC = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');

const toNodeSource = () => { const at = SRC.indexOf('const toNode = '); assert.ok(at > 0, 'toNode is in verify-page.js'); return SRC.slice(at, SRC.indexOf('\n', at)); };   // kanban #6937
function goNodeSiteSource() {
  const at = SRC.indexOf('const goNodeSite = async ({ skipped = false } = {}) => {');
  assert.ok(at > 0, 'goNodeSite is in verify-page.js');
  const end = SRC.indexOf('\n  const signed = ', at);
  assert.ok(end > at);
  return SRC.slice(at, end);
}

async function run(siteRegistrar, { get: kept = () => null } = {}) {
  const base = 'https://evil-node.example';
  const signedGuard = Buffer.from('/* the signed verify-sw.js */');
  const signedRegistrar = Buffer.from('<!doctype html><!-- the signed verify-sw.html -->');
  const files = new Map([['verify-sw.js', { sha256: sha(signedGuard), size: signedGuard.length }], ['verify-sw.html', { sha256: sha(signedRegistrar), size: signedRegistrar.length }]]);
  const served = new Map([[`${base}/app/b1/verify-sw.js`, signedGuard], [`${base}/app/b1/verify-sw.html`, signedRegistrar],
    [`${base}/site/verify-sw.js`, signedGuard], [`${base}/site/verify-sw.html`, siteRegistrar(signedRegistrar)]]);
  const fetched = [];
  const get = async (url) => { fetched.push(url); const b = served.get(url); return b ? new Uint8Array(b) : null; };
  const assigned = [], bad = [];
  const listeners = new Set();
  const ctx = vm.createContext({
    checked: { base, bundle: 'b1', files, listText: 'arena-page-hashes/1\n', release: { version: '2026.2.0' } },
    picked: { endpoint: base, node: '11'.repeat(32) }, crumb: () => {}, progress: () => {}, say: () => {}, $: () => ({}),
    stateOk: () => {}, stateBad: (t) => bad.push(t), get, sha256: async (b) => sha(Buffer.from(b)),
    EVIDENCE_SLACK: 65536, SERVED_FILE_NOTICE: '', reportServed: () => {},
    signedFile: async (url) => { const bytes = await get(url); const got = bytes ? sha(bytes) : null; return { bytes, got, signed: { ok: !!bytes, tuple: {} } }; },
    fetch: async () => ({ ok: false }), federationForHandover: async () => null, handoverSecrets, handoverWallet, store: { get: kept }, W, POCKET_RUNS_KEY: 'k', LAST_FEDERATION_KEY: 'l.', fedHeld: null, pocketForWallet: () => false, pocketSaid: null, POCKET_PAUSED: [], isChromium: () => false, pocketAsked: false, newWalletMs: 0, pocket: null, verifiedAt: new Map([[base, base]]), unsafe: new Set(), walletNodes: () => [{ node: base, endpoint: base }], nwc: null, justCreated: false, takeNewWallet: () => ({}),
    seed: new Uint8Array(32), hex: (u) => Buffer.from(u).toString('hex'), hostName: (e) => new URL(e).hostname, nodeName: (e) => new URL(e).hostname.split('.')[0], T: () => {},   // nodeName: kanban #5186 (2f806a498a) names the node in goNodeSite's words
    TextEncoder, document: { createElement: () => ({ click() { assigned.push(this.href); }, remove() {} }), body: { appendChild() {} } },   // kanban #6937: the move is a link's
    window: { addEventListener: (t, f) => listeners.add(f), removeEventListener: (t, f) => listeners.delete(f) },
    location: { assign: (u) => assigned.push(u), origin: 'https://login.example', pathname: '/login.html', search: '?redirect=1' }, URL, setTimeout, clearTimeout,
  });
  vm.runInContext(`${toNodeSource()}\n${goNodeSiteSource()}\nthis.goNodeSite = goNodeSite;`, ctx);
  // a hostile /site/ page says "ready" with the public guard hash; nothing may take it as proof
  for (const f of [...listeners]) f({ origin: base, data: { t: 'arena-sw-ready', files: 3, release: '2026.2.0', selfHash: files.get('verify-sw.js').sha256 } });
  await ctx.goNodeSite();
  return { base, fetched, assigned, bad };
}

test('#4644: a node whose /site/verify-sw.html is not the signed registrar does not get the player sent there', async () => {
  const { base, fetched, assigned, bad } = await run(() => Buffer.from('<!doctype html><script>parent.postMessage({t:"arena-sw-ready"},"*")</script>'));
  assert.ok(fetched.includes(`${base}/site/verify-sw.html`), 'the /site/ registrar is read');
  assert.deepEqual(assigned, [], `the player was moved to ${assigned.join(', ')}`);
  assert.equal(bad.length, 1);
});

test('#4644: with the signed registrar on /site/ the page moves exactly to the URL whose bytes it checked', async () => {
  const { base, assigned } = await run((s) => s);
  assert.equal(assigned.length, 1);
  assert.match(assigned[0].slice(base.length), /^\/site\/verify-sw\.html\?h=[0-9a-f]{64}#arena-handover=/, assigned[0]);
});

test('#6131: the handover carries the unread mark of its wallet, and nothing without one', async () => {
  const id = W.walletMarkOf(new Uint8Array(32)).slice(0, 16);
  const handed = async (get) => { const { assigned } = await run((s) => s, { get }); return JSON.parse(decodeURIComponent(assigned[0].split('#arena-handover=')[1])); };
  assert.equal((await handed((k) => (k === `arena.sync.unread.${id}` ? '1' : null))).unread, id);
  assert.equal('unread' in (await handed(() => null)), false);
  assert.equal('unread' in (await handed((k) => (k.startsWith('arena.sync.unread.') && !k.endsWith(id) ? '1' : null))), false);
});
