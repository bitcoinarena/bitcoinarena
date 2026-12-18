// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895, verify-pocket.js) and the lobby's mount (wallet-frame.js mountWalletFrame): the flag,
// the trusted origin = the login page's own (self-hosted too), the lobby's tab opened at the click, the pairing answered to our origin only,
// the pairing popup; the lobby frames the wallet page only from the origin handed over and talks to it only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pocketFlag, installPocket, loginAddress, walletKeyCookie, POCKET_FLAG_KEY } from '../src/verify-pocket.js';
import { mountWalletFrame, balanceLabel, sealWallet, openSealedWallet, walletKeyOf, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY, WALLET_SEALED_KEY } from '../src/wallet-frame.js';

const kv = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); return true; }, m }; };
function fakeWin(href, { opener = null } = {}) {
  const listeners = { message: [] }, clicks = [];
  const opened = [];
  const win = {
    location: new URL(href), opener,
    addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
    document: { addEventListener: (t, f) => clicks.push(f), cookie: '' },
    open: (u, name) => { const tab = { closed: false, name, location: { href: u }, document: { title: '', body: { style: {}, textContent: '' } } }; opened.push(tab); return tab; },
    close: () => { win.closed = true; },
  };
  return { win, fire: (ev) => listeners.message.forEach((f) => f(ev)), click: (id) => clicks.forEach((f) => f({ target: { closest: (sel) => (sel.includes(`#${id}`) ? { id } : null) } })), opened };
}

test('#4895 #5152 the flag: on by default on testnet, never on mainnet; ?pocket=0 opts out and is kept, ?pocket=1 opts in again', () => {
  const s = kv();
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), true, 'testnet: on with nothing asked or kept (owner 2026-12-17)');
  assert.equal(pocketFlag({ search: '', store: s, testnet: false }), false, 'mainnet: off by default');
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: false }), false, 'never on mainnet, even when asked');
  assert.equal(pocketFlag({ search: '?pocket=0', store: s, testnet: true }), false, 'the opt-out');
  assert.equal(s.m.get(POCKET_FLAG_KEY), '0');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false, 'the opt-out is kept');
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: true }), true, 'opted in again');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), true, 'kept on');
  const old = kv(); old.set(POCKET_FLAG_KEY, '');
  assert.equal(pocketFlag({ search: '', store: old, testnet: true }), true, 'an older browser that once forgot ?pocket=1 is on by default now');
  const broken = { get: () => { throw new Error('no storage'); }, set: () => { throw new Error('no storage'); } };
  assert.equal(pocketFlag({ search: '', store: broken, testnet: true }), true, 'no storage: the default');
  assert.equal(pocketFlag({ search: '?pocket=0', store: broken, testnet: true }), false, 'no storage: the opt-out for this visit');
});

test('#4895 off: nothing changes - no listener, no tab, the hand-over as before', () => {
  const w = fakeWin('https://arena-verify.github.io/login.html');
  const p = installPocket({ win: w.win, on: false, pairing: () => ({ seedHex: 'aa'.repeat(32) }) });
  w.click('signin');
  assert.equal(w.opened.length, 0); assert.equal('go' in p, false, 'kanban #5089: no go() - the tab always moves as today'); assert.deepEqual(p.handover(), {});
});

test('#4895 on: the same tab - no window at the click; the hand-over carries the wallet sealed under a key kept in this origin\'s cookie (self-hosted too)', async () => {
  const w = fakeWin('http://localhost:8000/arena/login.html?net=testnet&pocket=1#x');
  const seed = 'ab'.repeat(32), nodes = [{ node: 'cd'.repeat(32), endpoint: 'https://seat1' }];
  const p = installPocket({ win: w.win, on: true, pairing: () => ({ seedHex: seed, nwc: null, nodes }) });
  w.click('signin');
  assert.equal(w.opened.length, 0, 'no new tab, no popup');
  assert.equal('go' in p, false, 'kanban #5089: no go() - this tab moves as today');
  assert.deepEqual(await p.prepare(), { ok: true, why: null });   // kanban #5095: { ok, why }
  const h = p.handover();
  assert.equal(h.wallet, 'http://localhost:8000/arena/wallet.html'); assert.equal(h.login, 'http://localhost:8000/arena/login.html?net=testnet&pocket=1');
  assert.match(w.win.document.cookie, /^arena_wk=[0-9a-f]{64}; Path=\/; Max-Age=2592000; SameSite=None; Secure$/, 'SameSite=None: the frame in a node page may read it');
  const key = walletKeyOf(w.win.document.cookie);
  assert.ok(!h.walletSealed.includes(seed), 'the node gets ciphertext only');
  assert.deepEqual(await openSealedWallet(key, h.walletSealed), { seed, nwc: null, nodes, federation: null });
  assert.equal(await openSealedWallet('00'.repeat(32), h.walletSealed), null, 'another key opens nothing');
  assert.equal(walletKeyCookie({ cookie: `x=1; arena_wk=${key}` }), key, 'made once, read after');
  assert.equal(loginAddress(new URL('https://a.example/x/login.html?pair=1&node=https%3A%2F%2Fs&logout=1#f')), 'https://a.example/x/login.html?node=https%3A%2F%2Fs');
});

test('#4895 a sealed wallet altered by the node does not open', async () => {
  const k = '11'.repeat(32), s = await sealWallet(k, { seed: 'ef'.repeat(32), nodes: [] });
  const flipped = s.slice(0, -6) + (s.slice(-6, -5) === 'A' ? 'B' : 'A') + s.slice(-5);
  assert.equal(await openSealedWallet(k, flipped), null);
});

test('#4895 the login page answers a pairing ask of its own origin only, to the asking frame', () => {
  const w = fakeWin('https://arena-verify.github.io/login.html');
  const seed = 'ab'.repeat(32), got = [];
  installPocket({ win: w.win, on: true, pairing: () => ({ seedHex: seed, nwc: null, nodes: [{ node: 'cd'.repeat(32), endpoint: 'https://seat1' }] }) });
  const source = { postMessage: (m, o) => got.push({ m, o }) };
  w.fire({ origin: 'https://seat1', source, data: { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n' } });
  assert.equal(got.length, 0, 'a node page asking gets nothing');
  w.fire({ origin: 'https://arena-verify.github.io', source, data: { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n' } });
  assert.equal(got.length, 1); assert.equal(got[0].o, 'https://arena-verify.github.io', 'posted with our own origin as target'); assert.equal(got[0].m.seed, seed);
});

test('#4895 the pairing popup posts to its opener (the frame) and its frames with our origin as target, then closes', async () => {
  const posted = [];
  const frames = [{ postMessage: (m, o) => posted.push({ m, o }) }, { postMessage: (m, o) => posted.push({ m, o }) }];
  const w = fakeWin('https://arena-verify.github.io/login.html?pair=1&pocket=1&node=https%3A%2F%2Fseat3', { opener: { frames, postMessage: (m, o) => posted.push({ m, o }) } });
  const p = installPocket({ win: w.win, on: true, pairing: () => ({ seedHex: 'ef'.repeat(32), nodes: [] }) });
  assert.equal(p.pairOnly, true);
  assert.equal(p.pairOpener(), true);
  assert.equal(posted.length, 3, 'the frame that opened it, and its frames'); assert.ok(posted.every((x) => x.o === 'https://arena-verify.github.io' && x.m.t === 'paired'));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(w.win.closed, true);
});

test('#4895 the lobby frames the wallet page only from the handed-over origin, hears it only, hands it the sealed wallet, lays it over the first paid tap', async () => {
  const store = { m: new Map(), getItem(k) { return this.m.get(k) ?? null; } };
  const doc = { body: { appendChild: (f) => { doc.appended = f; } }, createElement: () => ({ style: {}, setAttribute() {}, contentWindow: { postMessage() {} } }) };
  const ls = []; const win = { location: { origin: 'https://seat2.example' }, addEventListener: (t, f) => ls.push(f), open: (u) => { win.openedUrl = u; return {}; } };
  assert.equal(mountWalletFrame({ doc, win, store }), null, 'nothing handed over: no frame');
  store.m.set(WALLET_FRAME_KEY, 'https://arena-verify.github.io/wallet.html'); store.m.set(WALLET_LOGIN_KEY, 'https://other.example/login.html');
  assert.equal(mountWalletFrame({ doc, win, store }), null, 'the frame and the login page of two origins: none');
  store.m.set(WALLET_LOGIN_KEY, 'https://arena-verify.github.io/login.html?net=testnet');
  const states = [];
  const w = mountWalletFrame({ doc, win, store, onState: (s) => states.push(s) });
  assert.equal(doc.appended.src, 'https://arena-verify.github.io/wallet.html');
  for (const f of ls) f({ source: w.frame.contentWindow, origin: 'https://evil.example', data: { proto: WALLET_FRAME_PROTO, t: 'state', paired: true } });
  for (const f of ls) f({ source: {}, origin: 'https://arena-verify.github.io', data: { proto: WALLET_FRAME_PROTO, t: 'state', paired: true } });
  assert.equal(states.length, 0, 'another origin or another window: not heard');
  for (const f of ls) f({ source: w.frame.contentWindow, origin: 'https://arena-verify.github.io', data: { proto: WALLET_FRAME_PROTO, t: 'state', paired: true, hoster: 'aa', ms: 3 } });
  assert.equal(states.length, 1); assert.equal(w.state.paired, true);
  // the frame asks for the sealed wallet: handed with the login address, to the trusted origin only
  const sent = []; w.frame.contentWindow.postMessage = (m, o) => sent.push({ m, o });
  store.m.set(WALLET_SEALED_KEY, 'v1.' + 'A'.repeat(60));
  const w2 = mountWalletFrame({ doc, win, store }); const sent2 = []; w2.frame.contentWindow.postMessage = (m, o) => sent2.push({ m, o });
  for (const f of ls) f({ source: w2.frame.contentWindow, origin: 'https://arena-verify.github.io', data: { proto: WALLET_FRAME_PROTO, t: 'state', paired: false, wantsSealed: true } });
  assert.equal(sent2.length, 1); assert.equal(sent2[0].o, 'https://arena-verify.github.io'); assert.equal(sent2[0].m.sealed, 'v1.' + 'A'.repeat(60));
  assert.equal(sent2[0].m.login, 'https://arena-verify.github.io/login.html?net=testnet');
  // the first paid tap: the frame laid over the button until it says paired
  const tapP = w2.overlay({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 300, height: 80 }) });
  assert.match(w2.frame.style.cssText, /position:fixed;left:10px;top:20px;width:300px;height:80px/);
  for (const f of ls) f({ source: w2.frame.contentWindow, origin: 'https://arena-verify.github.io', data: { proto: WALLET_FRAME_PROTO, t: 'state', paired: true, how: 'storage-access' } });
  assert.equal((await tapP).how, 'storage-access'); assert.match(w2.frame.style.cssText, /visibility:hidden/);
  assert.equal(w.pairPopup, undefined, 'the frame opens the pairing popup itself (review #4916 F3)');
  assert.deepEqual(balanceLabel({ ok: true, totalMsat: '3020000', line: '120 sat in play this round' }), { sats: '3020', line: '120 sat in play this round' });
});

test('#4895 the node\'s hand-over page keeps the frame\'s two addresses only when they share one origin', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
  assert.match(html, /wf\.origin === lg\.origin\) \{ localStorage\.setItem\('arena\.wallet\.frame', wf\.href\); localStorage\.setItem\('arena\.wallet\.login', lg\.href\);/);
  assert.match(html, /localStorage\.setItem\('arena\.wallet\.sealed', handover\.walletSealed\)/, 'the sealed wallet kept, ciphertext only');
});

test('#4895 a browser that cannot keep a key object (WebKit: "The object can not be cloned") still keeps the login, under raw key bytes', async () => {
  const { rememberLogin, recallLogin } = await import('../src/remember-login.js');
  const m = new Map();
  const kv = { put: async (id, v) => { if (v.key) { const e = new Error('The object can not be cloned.'); e.name = 'DataCloneError'; throw e; } m.set(id, v); },
    get: async (id) => m.get(id), del: async (id) => m.delete(id) };
  const seed = new Uint8Array(32).fill(7);
  assert.deepEqual(await rememberLogin(kv, { seed, nwc: null }), { kept: true, keyProtected: false });   // kanban #5091
  assert.ok([...m.values()][0].rawKey, 'kept with raw key bytes');
  assert.deepEqual((await recallLogin(kv)).seed, seed);
});

test('#5095 prepare says why when there is no wallet to seal, and when the frame is off', async () => {
  const w = fakeWin('http://localhost:8000/arena/login.html?net=testnet&pocket=1#x');
  const p = installPocket({ win: w.win, on: true, pairing: () => null });
  const r = await p.prepare();
  assert.equal(r.ok, false); assert.match(r.why, /no signed-in wallet/);
  assert.equal(p.handover().walletSealed, undefined);
  const off = installPocket({ win: w.win, on: false, pairing: () => null });
  assert.equal((await off.prepare()).ok, false);
});

test('#5086 with the wallet frame on the hand-over carries no seed and no NWC; off, as before', async () => {
  const { handoverSecrets } = await import('../src/verify-pocket.js');
  assert.deepEqual(handoverSecrets({ pocketOn: true, seedHex: 'ab'.repeat(32), nwc: 'nostr+walletconnect://x' }), {});
  assert.deepEqual(handoverSecrets({ pocketOn: false, seedHex: 'ab'.repeat(32), nwc: 'nostr+walletconnect://x' }), { seed: 'ab'.repeat(32), nwc: 'nostr+walletconnect://x' });
  assert.deepEqual(handoverSecrets({ pocketOn: false, seedHex: 'ab'.repeat(32), nwc: null }), { seed: 'ab'.repeat(32) });
  const page = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const h = page.slice(page.indexOf('const handover = {'), page.indexOf('location.assign(', page.indexOf('const handover = {')));
  assert.doesNotMatch(h, /seed: hex\(seed\)|\{ nwc \}/, 'the hand-over names the seed and NWC only through handoverSecrets');
});
