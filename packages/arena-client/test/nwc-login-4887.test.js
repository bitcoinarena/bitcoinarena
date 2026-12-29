// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NOSTR WALLET CONNECT AT SIGN-IN, THE REMEMBERED LOGIN, LOG OUT (kanban #4887, the owner 2026-12-13): the NWC link is sealed inside the
// wallet backup's blob on the nodes (one setup ever, restored at every sign-in) and handed to the node's /site/; the login page keeps the
// login on this device under a non-extractable key; Log out in the node chooser, the node bar and the lobby's menu forgets it on both origins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as S from '../src/sync-crypto.js';
import { rememberLogin, recallLogin, forgetLogin, REMEMBER_ID, REMEMBER_MS } from '../src/remember-login.js';

const NWC = 'nostr+walletconnect://' + 'ab'.repeat(32) + '?relay=wss%3A%2F%2Frelay.example&secret=' + 'cd'.repeat(32);
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const mapKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); } }; };

test('#4887 the NWC link is sealed inside the wallet blob and comes back when it opens; a blob without one has none', async () => {
  const K = crypto.getRandomValues(new Uint8Array(32));
  const with1 = await S.sealBlob(K, { seed: '11'.repeat(32), set: ['22'.repeat(32)], created: 1, nwc: NWC }, 2n);
  assert.equal((await S.openBlob(K, with1, 2n)).nwc, NWC);
  assert.ok(!new TextDecoder().decode(with1).includes('walletconnect'), 'never readable without K');
  const none = await S.openBlob(K, await S.sealBlob(K, { seed: '11'.repeat(32), set: [], created: 1 }, 2n), 2n);
  assert.equal(none.nwc, undefined);
  const w = read('../src/sync-wallet.js');
  assert.match(w, /nwc: typeof blob\.nwc === 'string' \? blob\.nwc : null/, 'sign-in answers the restored link');
  assert.match(w, /nwc: nwc === undefined \? \(signedIn\.nwc \|\| null\) : nwc/, 'a re-share keeps the link the wallet had');
});

test('#4887 the remembered login: sealed under a non-extractable key, opened again, forgotten, too old, altered', async () => {
  const kv = mapKv(), seed = new Uint8Array(32).fill(5);
  await rememberLogin(kv, { seed, nwc: NWC });
  const kept = kv.m.get(REMEMBER_ID);
  assert.equal(kept.key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', kept.key));
  assert.ok(!Buffer.from(kept.sealed).toString('hex').includes('05'.repeat(32)), 'the seed is not in the store in the clear');
  const r = await recallLogin(kv);
  assert.deepEqual([...r.seed], [...seed]); assert.equal(r.nwc, NWC);
  assert.equal(await recallLogin(kv, { nowMs: () => Date.now() + REMEMBER_MS + 1 }), null, 'asked again after 30 days');
  await rememberLogin(kv, { seed });
  kv.m.get(REMEMBER_ID).sealed[3] ^= 1;
  assert.equal(await recallLogin(kv), null, 'altered: not opened');
  await rememberLogin(kv, { seed });
  await forgetLogin(kv);
  assert.equal(await recallLogin(kv), null);
});

test('#4887 the login page: NWC at sign-in and create, the login remembered and opened, Log out on both origins, NWC handed over', () => {
  const js = read('../src/verify-page.js'), html = read('../src/verify-page.html');
  for (const id of ['nwc-in', 'remember', 'bar-logout', 'nodes-logout']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, />Nostr Wallet Connect<\/summary>/);
  assert.match(js, /found = await servers\(\); made = await W\.createPortableWallet\(\{ name, pin, seed: s, servers: found, fewOk: onTestnet\(\), onStep: step, nwc \}\)/);
  assert.match(js, /W\.resharePortableWallet\(\{ name, pin, signedIn: r, servers: set, onStep: \(x, d\) => st\.step\(x, d\), \.\.\.\(newNwc \? \{ nwc: newNwc \} : \{\}\) \}\)/);
  assert.match(js, /nwc = newNwc \|\| r\.nwc \|\| null;/);
  assert.match(js, /await rememberLogin\(rememberKv, \{ seed: s, nwc \}\)/);
  assert.match(js, /signed\(r\.seed, 'Signed in - remembered on this device/);
  assert.match(js, /loggingOut \? forgetLogin\(rememberKv\)/);
  // kanban #4895, #5086: the seed and the connection go through handoverWallet - as before with the pocket flag off, neither with it on
  assert.match(js, /\.\.\.handoverWallet\(\{ on: pocketOn, seedHex: hex\(seed\), nwc, free \}\), \.\.\.\(justCreated \? \{ welcome: true \} : \{\}\), list: c\.listText/);
  assert.match(readFileSync(new URL('../src/verify-pocket.js', import.meta.url), 'utf8'), /return \{ seed: seedHex, \.\.\.\(nwc \? \{ nwc \} : \{\}\) \};/);
  assert.match(js, /#arena-logout=\$\{encodeURIComponent\(here\)\}/);
});

const storage = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test('#4887 the node\'s registrar keeps the NWC link and the way back, and logs out', () => {
  const html = read('../../../src/arena-ui/verify-sw.html');
  assert.match(html, /localStorage\.setItem\('arena\.nwc', handover\.nwc\)/);
  assert.match(html, /localStorage\.setItem\('arena\.login\.back', back\)/);
  const fn = /(window\.ARENA_LOGOUT_HERE = \(\) => \{[\s\S]*?\n\};)/.exec(html)[1];
  const cur = 'aa'.repeat(32);
  const localStorage = storage({ 'arena.seeds': JSON.stringify([{ hex: cur, from: 'imported' }, { hex: 'bb'.repeat(32), from: 'made' }]), 'arena.nwc': NWC, 'arena.login.back': 'https://x/' });
  const sessionStorage = storage({ 'arena.player.seed': cur });
  const ctx = vm.createContext({ window: {}, localStorage, sessionStorage, JSON, String, Array });
  vm.runInContext(fn, ctx); ctx.window.ARENA_LOGOUT_HERE();
  assert.deepEqual(JSON.parse(localStorage.getItem('arena.seeds')).map((x) => x.hex), ['bb'.repeat(32)]);
  assert.equal(localStorage.getItem('arena.nwc'), null);
  assert.equal(sessionStorage.getItem('arena.player.seed'), null);
});

test('#4887 the lobby\'s menu: Log out clears this origin and opens the login page with ?logout=1', () => {
  const html = read('../../../src/arena-ui/index.html');
  assert.equal((html.match(/class="arena-nav-logout"/g) || []).length, 2, 'in both menus');
  const fn = /(window\.ARENA_LOG_OUT = \(\) => \{[\s\S]*?\n  \};)/.exec(html)[1];
  const localStorage = storage({ 'arena.seeds': JSON.stringify([{ hex: 'aa'.repeat(32), from: 'imported' }]), 'arena.nwc': NWC, 'arena.login.back': 'https://arena-verify.github.io/login.html?net=testnet' });
  const sessionStorage = storage({ 'arena.player.seed': 'aa'.repeat(32) });
  let went = null;
  // kanban #5121: the page reaches the browser's store through its one door, ARENA_BROWSER_STORE (join.test.js counts the direct uses)
  const ctx = vm.createContext({ window: { ARENA_BROWSER_STORE: () => localStorage }, localStorage, sessionStorage, JSON, String, Array, URL, location: { assign: (u) => { went = u; }, reload: () => { went = 'reload'; } } });
  vm.runInContext(fn, ctx); ctx.window.ARENA_LOG_OUT();
  assert.equal(went, 'https://arena-verify.github.io/login.html?net=testnet&logout=1');
  assert.equal(localStorage.getItem('arena.nwc'), null);
  assert.equal(JSON.parse(localStorage.getItem('arena.seeds')).length, 0);
});

test('#4887 a return visit with a kept node and a remembered login goes straight to it; offline: a red card with the node list below it and Log out', () => {
  const js = read('../src/verify-page.js'), html = read('../src/verify-page.html');
  assert.match(js, /homeRun = !!\(chosen && chosen\.endpoint && !confirmRound && await rememberedP\);/);
  assert.match(js, /if \(homeRun\) \{ show\(null\);/, 'no list');
  assert.match(js, /if \(!holdForm && !homeRun\) \$\('signin-form'\)\.className = '';/, 'no form');
  assert.match(js, /setTimeout\(\(\) => \{ if \(!facts\.has\(chosen\.node\)\) homeFailed\(`Node \$\{nodeName\(chosen\.endpoint\)\} is offline`\); \}, HOME_WAIT_MS\)/);
  assert.match(js, /const HOME_WAIT_MS = 3000;/);
  for (const id of ['home-offline', 'home-offline-title', 'home-logout']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.ok(!/id="home-again"/.test(html), 'no Log in again button (the owner\'s correction): the list is shown right below the card');
  assert.match(js, /\$\('home-offline'\)\.className = 'card errcard';\n\s+\$\('home-logout'\)\.onclick = logOut;\n\s+show\('nodes-step'\);/);
});

test('#4888 a wallet made on the login page gets the faucet\'s start grant in the lobby', () => {
  const js = read('../src/verify-page.js'), sw = read('../../../src/arena-ui/verify-sw.html');
  // every new wallet ends at its words (kanban #7855 gave that one way out to the Nostr login too): created unless the caller says the wallet was there before
  assert.match(js, /const showWords = \(s, shown = null, \{ created = true, taken = \(\) => \{\} \} = \{\}\) => \{/);
  assert.match(js, /if \(created\) justCreated = true; taken\(\); signed\(s, created \? 'Account created\.' : 'Opened with your Nostr account\.'\);/);
  assert.match(js, /if \(made\.seed\) \{ nwc = made\.nwc; showWords\(made\.seed, wordsMade\.get\(hex\(made\.seed\)\) \|\| null\); \}\n\s+else showWords\(w\.seed, w\.words\);/, 'Create names no `created`: it is one');
  assert.match(js, /if \(made\) \{ \$\('words-note'\)\.className = 'hidden'; showWords\(s, null, more\); \}/);
  assert.match(read('../src/verify-nostr.js'), /const created = got\.created \|\| [\s\S]{0,2000}?finish\(got\.seed, made, \{ created, /, 'a Nostr login that made the wallet says so');
  assert.match(js, /\.\.\.\(justCreated \? \{ welcome: true \} : \{\}\), list: c\.listText,/);   // kanban #4895 part 4: the welcome comes in pocket mode too, and the lobby hands it on to the main wallet (ARENA_POCKET_SWEEP('welcome'))
  assert.match(sw, /if \(handover\.welcome === true && !localStorage\.getItem\('arena\.welcome\.pending'\)\) localStorage\.setItem\('arena\.welcome\.pending', '1'\);/);
});

