// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895, verify-pocket.js) and the lobby's mount (wallet-frame.js mountWalletFrame): the flag,
// the trusted origin = the login page's own (self-hosted too), the lobby's tab opened at the click, the pairing answered to our origin only,
// the pairing popup; the lobby frames the wallet page only from the origin handed over and talks to it only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pocketFlag, installPocket, loginAddress, POCKET_FLAG_KEY } from '../src/verify-pocket.js';
import { mountWalletFrame, balanceLabel, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY } from '../src/wallet-frame.js';

const kv = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); return true; }, m }; };
function fakeWin(href, { opener = null } = {}) {
  const listeners = { message: [] }, clicks = [];
  const opened = [];
  const win = {
    location: new URL(href), opener,
    addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
    document: { addEventListener: (t, f) => clicks.push(f) },
    open: (u, name) => { const tab = { closed: false, name, location: { href: u }, document: { title: '', body: { style: {}, textContent: '' } } }; opened.push(tab); return tab; },
    close: () => { win.closed = true; },
  };
  return { win, fire: (ev) => listeners.message.forEach((f) => f(ev)), click: (id) => clicks.forEach((f) => f({ target: { closest: (sel) => (sel.includes(`#${id}`) ? { id } : null) } })), opened };
}

test('#4895 the flag: testnet only, ?pocket=1 kept, ?pocket=0 forgets', () => {
  const s = kv();
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: false }), false, 'never off testnet');
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: true }), true);
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), true, 'kept');
  assert.equal(pocketFlag({ search: '?pocket=0', store: s, testnet: true }), false);
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false);
  assert.equal(s.m.get(POCKET_FLAG_KEY), '');
});

test('#4895 off: nothing changes - no listener, no tab, the hand-over as before', () => {
  const w = fakeWin('https://arena-verify.github.io/login.html');
  const p = installPocket({ win: w.win, on: false, pairing: () => ({ seedHex: 'aa'.repeat(32) }) });
  w.click('signin');
  assert.equal(w.opened.length, 0); assert.equal(p.go('https://seat1/site/'), false); assert.deepEqual(p.handover(), {});
});

test('#4895 on: the lobby\'s tab opened at the sign-in click, the node page opened in it; the hand-over names this page\'s own origin (self-hosted too)', () => {
  const w = fakeWin('http://localhost:8000/arena/login.html?net=testnet&pocket=1#x');
  const p = installPocket({ win: w.win, on: true, pairing: () => null });
  assert.equal(p.go('https://seat1/site/'), false, 'no click yet: this tab moves as today');
  w.click('signin');
  assert.equal(w.opened.length, 1);
  assert.equal(p.go('https://seat1/site/verify-sw.html#h'), true);
  assert.equal(w.opened[0].location.href, 'https://seat1/site/verify-sw.html#h');
  assert.deepEqual(p.handover(), { wallet: 'http://localhost:8000/arena/wallet.html', login: 'http://localhost:8000/arena/login.html?net=testnet&pocket=1' });
  w.click('nothing'); w.click('signin');
  assert.equal(w.opened.length, 1, 'one tab');
  assert.equal(loginAddress(new URL('https://a.example/x/login.html?pair=1&node=https%3A%2F%2Fs&logout=1#f')), 'https://a.example/x/login.html?node=https%3A%2F%2Fs');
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

test('#4895 the pairing popup posts to its opener\'s frames with our origin as target, then closes', async () => {
  const posted = [];
  const frames = [{ postMessage: (m, o) => posted.push({ m, o }) }, { postMessage: (m, o) => posted.push({ m, o }) }];
  const w = fakeWin('https://arena-verify.github.io/login.html?pair=1&pocket=1&node=https%3A%2F%2Fseat3', { opener: { frames } });
  const p = installPocket({ win: w.win, on: true, pairing: () => ({ seedHex: 'ef'.repeat(32), nodes: [] }) });
  assert.equal(p.pairOnly, true);
  assert.equal(p.pairOpener(), true);
  assert.equal(posted.length, 2); assert.ok(posted.every((x) => x.o === 'https://arena-verify.github.io' && x.m.t === 'paired'));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(w.win.closed, true);
});

test('#4895 the lobby frames the wallet page only from the handed-over origin, hears it only, the pairing popup is the login page', () => {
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
  w.pairPopup();
  const u = new URL(win.openedUrl);
  assert.equal(u.origin + u.pathname, 'https://arena-verify.github.io/login.html'); assert.equal(u.searchParams.get('pair'), '1'); assert.equal(u.searchParams.get('node'), 'https://seat2.example');
  assert.deepEqual(balanceLabel({ ok: true, totalMsat: '3020000', line: '120 sat in play this round' }), { sats: '3020', line: '120 sat in play this round' });
});

test('#4895 the node\'s hand-over page keeps the frame\'s two addresses only when they share one origin', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
  assert.match(html, /wf\.origin === lg\.origin\) \{ localStorage\.setItem\('arena\.wallet\.frame', wf\.href\); localStorage\.setItem\('arena\.wallet\.login', lg\.href\);/);
});
