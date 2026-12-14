// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4893 (the owner 2026-12-14: "a node page that checks itself proves nothing"; "Restlücke schließen"): the login page used to move the
// top window to https://<node>/site/verify-sw.html#arena-handover=<... the wallet's seed ...>. The browser fetches that page again at the
// navigation, and the guard (verify-sw.js) is fetched by the browser from the node at register() and at every update check - bytes no other
// origin can read or pin. Whatever the node sends there runs with the seed. No check, popup or postMessage can tell the honest guard from a
// copy that answers the same way, so the seed no longer goes to a node's origin at all (spec §25B.4): the lobby runs from this page's own,
// checked directory in its sandboxed frame, booted with the seed over a MessageChannel; what the hand-over carried besides the seed (the
// wallet connection, the start grant, the federation, the public routes, the verified nodes) is written into the frame's own store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { checkOwnDirectory, preloadFrameStore, framePrefs, FRAME_INDEX, OWN_ENTRY } from '../src/verify-page.js';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');
if (!globalThis.crypto) globalThis.crypto = webcrypto;

test('#4893 the login page never moves a seed to a node: no hand-over fragment, no move to a node\'s /site/', () => {
  assert.doesNotMatch(VP, /#arena-handover=/, 'no hand-over fragment is built');
  // the one move to a node's /site/ left is the log out (#4887): it carries this page's address, nothing else
  const moves = [...VP.matchAll(/location\.(assign|replace)\(`\$\{base\}\/site\/[^`]*`\)/g)].map((m) => m[0]);
  assert.deepEqual(moves, ['location.assign(`${base}/site/verify-sw.html#arena-logout=${encodeURIComponent(here)}`)']);
  assert.doesNotMatch(VP, /const goNodeSite = /);
  // a sign-in always starts the lobby here, in this page's frame
  const s = VP.slice(VP.indexOf('const signed = async (s, how) => {'), VP.indexOf('\n  };', VP.indexOf('const signed = async (s, how) => {')));
  assert.match(s, /runApp\(\);/);
  assert.doesNotMatch(s, /redirectMode|goNodeSite/);
});

test('#4893 the only way the seed leaves this page is the boot of its own frame, over the frame\'s MessageChannel', () => {
  const uses = [...VP.matchAll(/hex\(seed\)/g)].map((m) => VP.slice(Math.max(0, m.index - 160), m.index + 20));
  assert.equal(uses.length, 1, uses.join('\n---\n'));
  assert.match(uses[0], /l\.boot\(\{ t: 'boot'/);
  assert.match(VP, /frame = el\('iframe', \{ sandbox: 'allow-scripts'/, 'the frame stays an opaque origin');
});

const served = (map) => async (url) => {
  const b = map.get(String(url));
  return b ? new Response(b, { status: 200 }) : new Response('nope', { status: 404 });
};

test('#4893 the app\'s index.html is found beside the forwarding root as lobby.html, held to the list\'s index.html', async () => {
  assert.deepEqual(OWN_ENTRY, ['lobby.html', 'index.html']);
  const app = Buffer.from('<!doctype html><title>the app</title>'), client = Buffer.from('/* arena-client.js */');
  const files = new Map([['index.html', { sha256: sha(app), size: app.length }], ['arena-client.js', { sha256: sha(client), size: client.length }]]);
  const was = globalThis.fetch;
  try {
    // the login site: index.html forwards to login.html, the app's index.html is lobby.html
    globalThis.fetch = served(new Map([['https://login-a.example/index.html', Buffer.from('<!doctype html><meta http-equiv=refresh content="0;url=login.html">')],
      ['https://login-a.example/lobby.html', app], ['https://login-a.example/arena-client.js', client]]));
    const a = await checkOwnDirectory(files, 'https://login-a.example/login.html');
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal(a.entry, 'https://login-a.example/lobby.html');
    // a seat's /app/<bundle>/: index.html is the app itself, no lobby.html
    globalThis.fetch = served(new Map([['https://seat.example/app/b1/index.html', app], ['https://seat.example/app/b1/arena-client.js', client]]));
    const b = await checkOwnDirectory(files, 'https://seat.example/app/b1/verify.html');
    assert.equal(b.ok, true, JSON.stringify(b));
    assert.equal(b.entry, 'https://seat.example/app/b1/index.html');
    // neither is the release's: refused, named by the list's path
    globalThis.fetch = served(new Map([['https://login-c.example/index.html', Buffer.from('other')], ['https://login-c.example/lobby.html', Buffer.from('other too')],
      ['https://login-c.example/arena-client.js', client]]));
    const c = await checkOwnDirectory(files, 'https://login-c.example/login.html');
    assert.equal(c.ok, false);
    assert.equal(c.path, 'index.html');
  } finally { globalThis.fetch = was; }
});

test('#4893 the frame is pointed at the entry whose bytes were checked', () => {
  const r = VP.slice(VP.indexOf('const runApp = async () => {'), VP.indexOf('addEventListener(\'message\', async (ev) => {', VP.indexOf('const runApp = async () => {')));
  assert.match(r, /frame\.src = own\.entry;/);
  assert.doesNotMatch(r, /new URL\('index\.html', location\.href\)/);
});

// the frame's own store, as index.html's arena-frame/1 reads it: an index { next, slots } at FRAME_INDEX, each app key's value at its slot
const memStore = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); return true; }, del: (k) => { m.delete(k); return true; } }; };
const appView = async (fs) => { const ix = JSON.parse((await fs.get(FRAME_INDEX)) || '{"slots":{}}'); const o = {}; for (const [k, s] of Object.entries(ix.slots)) o[k] = await fs.get(s); return o; };

test('#4893 the frame\'s index key and its never-kept keys are the app\'s own', () => {
  assert.equal(FRAME_INDEX, 'arena-frame.index');
  assert.ok(INDEX.includes("INDEX = 'arena-frame.index'"));
  assert.ok(INDEX.includes('var NEVER = /^arena\\.(player\\.seed|seeds$|seed\\.held\\.)/'));
});

test('#4893 what the hand-over carried besides the seed reaches the framed app through its store', async () => {
  const fs = memStore();
  const node = 'ab'.repeat(32), nwc = `nostr+walletconnect://${'cd'.repeat(32)}?relay=wss%3A%2F%2Frelay.example&secret=${'ef'.repeat(32)}`;
  const prefs = framePrefs({ nwc, welcome: true, federation: 'fed1' + 'q'.repeat(30), alt: { 'beelink.tail.ts.net/guardian-6': 'seat6.testnet.example.org', bad: 'https://x/' },
    nodes: [{ node, endpoint: 'https://seat6.testnet.example.org' }, { node: 'zz', endpoint: 'http://plain.example' }] });
  assert.equal(await preloadFrameStore(fs, prefs), true);
  const v = await appView(fs);
  assert.equal(v['arena.nwc'], nwc);
  assert.equal(v['arena.welcome.pending'], '1');
  assert.equal(v['arena.wallet.invite'], 'fed1' + 'q'.repeat(30));
  assert.deepEqual(JSON.parse(v['arena.routes.alt']), { 'beelink.tail.ts.net/guardian-6': 'seat6.testnet.example.org' });
  assert.deepEqual(JSON.parse(v['arena.nodes.testnet']), [{ endpoint: 'https://seat6.testnet.example.org', node }]);
  assert.equal(Object.keys(v).some((k) => /seed/.test(k)), false, 'no seed key');
});

test('#4893 a value the app kept stands (invite, pending grant); its other slots are untouched and never reused', async () => {
  const fs = memStore();
  await fs.put(FRAME_INDEX, JSON.stringify({ next: 3, slots: { 'arena.wallet.invite': 's1', 'arena.games.last': 's2' } }));
  await fs.put('s1', 'fed1keptkeptkeptkeptkeptkept'); await fs.put('s2', 'x');
  assert.equal(await preloadFrameStore(fs, framePrefs({ federation: 'fed1' + 'n'.repeat(30), welcome: true, alt: {}, nodes: [] })), true);
  const v = await appView(fs);
  assert.equal(v['arena.wallet.invite'], 'fed1keptkeptkeptkeptkeptkept');
  assert.equal(v['arena.games.last'], 'x');
  assert.equal(v['arena.welcome.pending'], '1');
  const ix = JSON.parse(await fs.get(FRAME_INDEX));
  const used = Object.values(ix.slots);
  assert.equal(new Set(used).size, used.length, 'one slot per key');
  assert.ok(ix.next > Math.max(...used.map((s) => Number(s.slice(1)))), 'next is past every slot');
});

test('#4893 a seed or a kept phrase list is never written into the frame\'s store, whoever asks', async () => {
  const fs = memStore();
  await preloadFrameStore(fs, { 'arena.player.seed': { value: 'aa'.repeat(32) }, 'arena.seeds': { value: '[]' }, 'arena.seed.held.x': { value: '1' }, 'arena.ok': { value: 'y' } });
  const v = await appView(fs);
  assert.deepEqual(Object.keys(v), ['arena.ok']);
});

test('#4893 a wallet connection that is not one, and a non-https node, are not handed to the app', () => {
  const p = framePrefs({ nwc: 'javascript:alert(1)', alt: null, nodes: [{ node: 'x', endpoint: 'javascript:1' }] });
  assert.equal(p['arena.nwc'], undefined);
  assert.deepEqual(JSON.parse(p['arena.nodes.testnet'].value), []);
  assert.deepEqual(JSON.parse(p['arena.routes.alt'].value), {});
});

test('#4893 the lobby\'s sign-out also forgets the remembered login on this device', () => {
  const f = VP.slice(VP.indexOf("else if (m.t === 'sign-out')"), VP.indexOf('\n', VP.indexOf("else if (m.t === 'sign-out')")));
  assert.match(f, /logOut\(\)/);
});
