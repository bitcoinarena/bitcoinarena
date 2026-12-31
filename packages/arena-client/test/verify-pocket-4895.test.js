// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S SIDE OF THE WALLET FRAME (kanban #4895, verify-pocket.js) and the lobby's mount (wallet-frame.js mountWalletFrame): the flag,
// the trusted origin = the login page's own (self-hosted too), the lobby's tab opened at the click, the pairing answered to our origin only,
// the pairing popup; the lobby frames the wallet page only from the origin handed over and talks to it only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { pocketFlag, withoutPocket, handoverWallet, installPocket, loginAddress, walletKeyCookie, POCKET_FLAG_KEY, mainFederation, keptFederation, LAST_FEDERATION_KEY, POCKET_RUNS_KEY, pocketForWallet, walletSays, isChromium, pocketNodeElsewhere, POCKET_SWITCH, POCKET_WORDS, POCKET_PAUSED } from '../src/verify-pocket.js';
import { mountWalletFrame, balanceLabel, sealWallet, openSealedWallet, walletKeyOf, nodesForWallet, WALLET_FRAME_PROTO, WALLET_FRAME_KEY, WALLET_LOGIN_KEY, WALLET_SEALED_KEY } from '../src/wallet-frame.js';

const kv = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); return true; }, m }; };
import * as VP from '../src/verify-pocket.js';
import { stageWindow } from './stage-window.js';
import { createStage } from '../src/verify-stage.js';
import * as SP from '../src/stage-pocket-seed.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pageCurve } from '../src/page-curve.js';
const { stagePocketSeed, stagePocketPrint, STAGE_POCKET_KEY } = SP;   // kanban #8110: the real one, run inside goNodeSite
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

test('#4895 #5152 the flag under the word asked: off unless asked for (?pocket=1, that visit alone), never on mainnet (#6937, #7592)', () => {
  const s = kv();
  assert.equal(pocketFlag({ search: '', store: kv(), testnet: true }), true, 'the word of this network is new-chrome (kanban #5414): on with nothing asked');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true, word: 'asked' }), false, 'testnet: off with nothing asked (owner 2026-12-23: after the bars and the fast games)');
  assert.equal(pocketFlag({ search: '', store: s, testnet: false }), false, 'mainnet: off by default');
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: false }), false, 'never on mainnet, even when asked');
  assert.equal(pocketFlag({ search: '?pocket=0', store: s, testnet: true, word: 'asked' }), false, 'not with ?pocket=0');
  assert.ok(!s.m.get(POCKET_FLAG_KEY), 'nothing kept');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true, word: 'asked' }), false, 'nor on the next visit');
  s.set(POCKET_FLAG_KEY, '0'); assert.equal(pocketFlag({ search: '', store: s, testnet: true, word: 'asked' }), false, 'one kept from before counts no more'); assert.equal(s.m.get(POCKET_FLAG_KEY), '');
  assert.deepEqual(['?net=testnet&pocket=0', '?pocket=0', '', '?net=testnet'].map(withoutPocket), ['?net=testnet', '', '', '?net=testnet']);
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: true, word: 'asked' }), true, 'asked for');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true, word: 'asked' }), false, 'the visit after it: off again');
  const old = kv(); old.set(POCKET_FLAG_KEY, '1');
  assert.equal(pocketFlag({ search: '', store: old, testnet: true, word: 'asked' }), false, 'an older browser that kept ?pocket=1 is off too');
  const broken = { get: () => { throw new Error('no storage'); }, set: () => { throw new Error('no storage'); } };
  assert.equal(pocketFlag({ search: '', store: broken, testnet: true, word: 'asked' }), false, 'no storage: off');
  assert.equal(pocketFlag({ search: '?pocket=0', store: broken, testnet: true, word: 'asked' }), false, 'no storage: off with ?pocket=0');
  assert.equal(pocketFlag({ search: '?pocket=1', store: broken, testnet: true, word: 'asked' }), true, 'no storage: on when asked for');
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

test('#5414 the answer to a frame\'s ask names what the sealing knows: federation and before', async () => {
  const w = fakeWin('https://arena-verify.github.io/login.html'), got = [];
  const p = installPocket({ win: w.win, on: true, way: 'stage', pairing: () => ({ seedHex: 'ab'.repeat(32), nwc: null, nodes: [{ node: 'cd'.repeat(32), endpoint: 'https://seat1' }] }) });
  const ask = () => w.fire({ origin: 'https://arena-verify.github.io', source: { postMessage: (m) => got.push(m) }, data: { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n' } });
  ask();
  assert.equal(got[0].federation, null); assert.equal('before' in got[0], false);
  assert.equal((await p.prepare({ federation: 'fed-now', before: 'fed-before', elsewhere: true })).ok, true);
  ask();
  assert.equal(got[1].federation, 'fed-now'); assert.equal(got[1].before, 'fed-before'); assert.equal(got[1].elsewhere, true);
  assert.match(got[1].walletKey, /^[0-9a-f]{64}$/);
  // without the frame way the answer is the one of before: the federation travels in the sealed wallet alone
  const v = fakeWin('https://arena-verify.github.io/login.html'), said = [], q = installPocket({ win: v.win, on: true, pairing: () => ({ seedHex: 'ab'.repeat(32), nwc: null, nodes: [] }) });
  await q.prepare({ federation: 'fed-now', before: 'fed-before', elsewhere: true });
  v.fire({ origin: 'https://arena-verify.github.io', source: { postMessage: (m) => said.push(m) }, data: { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n' } });
  assert.deepEqual([said[0].federation, 'before' in said[0], 'elsewhere' in said[0]], [null, false, false]);
});

test('#8110 the answer to a frame\'s ask names a wallet made just now: on the stage way only, for that sealing and that wallet only', async () => {
  const asked = { proto: WALLET_FRAME_PROTO, ask: 'pair', nonce: 'n' }, first = 'ab'.repeat(32);
  for (const way of ['stage', 'move']) {
    let seed = first;
    const posted = [], got = [], w = fakeWin('https://arena-verify.github.io/login.html', { opener: { frames: [], postMessage: (m) => posted.push(m) } });
    const p = installPocket({ win: w.win, on: true, way, pairing: () => ({ seedHex: seed, nwc: null, nodes: [] }) });
    const ask = () => { w.fire({ origin: 'https://arena-verify.github.io', source: { postMessage: (m) => got.push(m) }, data: asked }); return got.at(-1); };
    assert.equal('made' in ask(), false);
    assert.equal((await p.prepare({ federation: 'fed-now', made: 123 })).ok, true);
    assert.equal(ask().made, way === 'stage' ? 123 : undefined);
    assert.equal(p.pairOpener(), true); assert.equal('made' in posted[0], false, 'the popup\'s message names none');
    seed = 'cd'.repeat(32);
    assert.equal('made' in ask(), false, 'another wallet signed in and not sealed yet: not its mark');
    seed = first;
    assert.equal((await p.prepare({ federation: 'fed-now' })).ok, true);
    assert.equal('made' in ask(), false, 'the next sealing names none');
  }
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
  assert.match(html, /wf\.origin === from && wf\.origin === lg\.origin\) \{ localStorage\.setItem\('arena\.wallet\.frame', wf\.href\); localStorage\.setItem\('arena\.wallet\.login', lg\.href\);/);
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
});

// THE LOGIN PAGE'S OWN goNodeSite, run as it is, with the real pocket: what leaves for the node is the address it moves to, and nothing else is looked at
const PAGE = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const cut = (from, to) => { const at = PAGE.indexOf(from), end = PAGE.indexOf(to, at); assert.ok(at > 0 && end > at, `${from} is in verify-page.js`); return PAGE.slice(at, end); };
const SEED = 'ab'.repeat(32), SECRET = 'cd'.repeat(32), NWC = `nostr+walletconnect://${'12'.repeat(32)}?relay=wss%3A%2F%2Frelay.example&secret=${SECRET}`;
async function leaves({ tab = null, flag, node, word = 'on', others = {}, made = 0, relay = 'none', chromium = true, runs = null, tells = true, stops = false, fed = 'fed1invite', held = null, kept = {}, second = null, tune = null, code = 'goNodeSite()', way, place = null, safari = way === 'stage' ? 'on' : 'off' }) {
  const base = 'https://seat1.example', sha = (b) => createHash('sha256').update(b).digest('hex'), bytes = new TextEncoder().encode('signed'), moved = [], bad = [], told = [], noted = [];
  const w = fakeWin('https://arena-verify.github.io/login.html?net=testnet');
  const page = stageWindow('https://arena-verify.github.io/login.html?net=testnet'); if (place) page.win.sessionStorage.setItem('arena.login.place', JSON.stringify(place)); if (tab) for (const [k, v] of tab) page.kept.set(k, v);
  const pocket = installPocket({ win: w.win, on: flag, ...(way ? { way } : {}), pairing: () => ({ seedHex: SEED, nwc: NWC, nodes: [{ node: '11'.repeat(32), endpoint: base }] }) });
  const file = { sha256: sha(bytes), size: bytes.length }, checkedAt = (at) => ({ ok: true, base: at, bundle: 'b1', files: new Map([['verify-sw.js', file], ['verify-sw.html', file]]), listText: 'list', release: { version: 'v' } });
  const asBrowser = { location: { protocol: 'https:', ancestorOrigins: { length: 0 } }, navigator: { serviceWorker: {}, locks: { request() {} }, ...(chromium ? { userAgentData: { brands: [{ brand: 'Chromium' }] } } : {}) } };
  const ctx = vm.createContext({ window: asBrowser, stageNew: (win) => VP.stageNew(win, safari), stage: createStage({ win: page.win }), checked: { base, bundle: 'b1', files: new Map([['verify-sw.js', file], ['verify-sw.html', file]]), listText: 'list', release: { version: 'v' } }, picked: { endpoint: base, node: '11'.repeat(32) },
    signedFile: async () => ({ bytes, got: file.sha256, signed: { ok: true, tuple: {} } }), sha256: async (b) => sha(b), EVIDENCE_SLACK: 0, SIGNED_FILES_REQUIRED: true, SERVED_FILE_NOTICE: '', reportServed() {},
    pocketNodeElsewhere, POCKET_SWITCH: { testnet4: word }, censusKeys: new Set(['11'.repeat(32), ...Object.keys(others)]), checkPick: async (x) => (others[x.node] === 'bad' ? { ok: false, why: 'x' } : checkedAt(x.endpoint)), checkOwnDirectory: async () => ({ ok: true }), ownFiles: () => [], localOk: false, listNetwork: 'testnet4',
    pocket, pocketForNode: async ({ base: at }) => ((at === base ? node : others[Object.keys(others).find((k) => at === `https://${k.slice(0, 2)}.example`)] === 'fits') ? { on: true, round: 'ee'.repeat(32), protocol: 42 } : { on: false, why: 'older rounds only' }), handoverWallet, federationForHandover: async () => { if (second) await second.wait; return fed; }, fedHeld: held, LAST_FEDERATION_KEY, fedsRead: [], store: { get: (k) => (k.startsWith(POCKET_RUNS_KEY) ? runs : kept[k] || null), set(k, v) { if (k.startsWith(POCKET_RUNS_KEY)) noted.push(v); else kept[k] = v; } }, POCKET_PAUSED, pocketSaid: { says: async (s, ms) => { told.push(`asked ${Buffer.from(s).toString('hex') === SEED}${ms ? ` ${ms}` : ''}`); const h = Buffer.from(s).toString('hex'); if (second && h === second.seed) return second.relay; if (second && !second.done) { second.done = true; setTimeout(() => { ctx.seed = Uint8Array.from(Buffer.from(second.seed, 'hex')); if (second.go) vm.runInContext('goNodeSite()', ctx); setTimeout(second.free, 40); }, 5); } return relay; }, tell: async () => { told.push('told'); return tells; } }, keptFederation, POCKET_RUNS_KEY, walletSays: (o) => walletSays({ ...o, word }), isChromium: () => chromium, pocketAsked: false, newWalletMs: made, seedMade: made ? Uint8Array.from(Buffer.from(SEED, 'hex')) : null, isB: 0, inviteFederationId: () => new Uint8Array(32), takesDeposits: () => true, takeNewWallet: () => ({ made: 5 }),
    get: async () => null, getJson: async () => null, fetch: async () => ({ ok: false }), seed: Uint8Array.from(Buffer.from(SEED, 'hex')), nwc: NWC, justCreated: true, verifiedAt: new Map([['11'.repeat(32), base], ...Object.keys(others).map((k) => [k, `https://${k.slice(0, 2)}.example`])]),
    hex: (u) => Buffer.from(u).toString('hex'), W: { walletMarkOf: () => '00'.repeat(32) }, crumb() {}, progress() {}, say() {}, $: () => ({}), stateOk() {}, stateBad: (t) => bad.push(t), T() {}, hostName: String, nodeName: String, URL, TextEncoder,
    document: { createElement: () => ({ click() { moved.push(this.href); }, remove() {} }), body: { appendChild() {} } }, location: { origin: 'https://arena-verify.github.io', pathname: '/login.html', search: '?net=testnet', assign: (u) => moved.push(u) } });
  // kanban #8110: the staged pocket's seed is made and kept by the real stage-pocket-seed.js, in this run's store, under locks of this page alone
  const heldLocks = new Set(), locks = { request: async (name, o, fn) => { if (o.ifAvailable && heldLocks.has(name)) return fn(null); heldLocks.add(name); return fn({ name }); } };
  Object.assign(ctx, { stagePocketSeed: (o) => stagePocketSeed({ ...o, heldMore: () => new Promise(() => {}) }), stagePocketPrint, stagePocketHas: SP.stagePocketHas, stagePocketKeep: SP.stagePocketKeep, stagePocketBorn: SP.stagePocketBorn, identitySecretFor, pageCurve, stagedPockets: new Map(), navLocks: () => locks, crypto: globalThis.crypto, sessionStorage: page.win.sessionStorage });
  if (tune) tune(ctx);
  // kanban #8415: the page's own line for what the wallet is handed (`unsafe`, `walletNodes`), over the real nodesForWallet
  ctx.nodesForWallet = nodesForWallet;
  await vm.runInContext(`${cut('const unsafe = new Set(), walletNodes = ', '\n')}\n${cut('const madeNow = ', '\n')}\n${cut('const toNode = ', '\n')}\n${cut('const goNodeSite = async ({ skipped = false } = {}) => {', '\n  const signed = ')}\n${code}`, ctx);
  if (code !== 'goNodeSite()') for (let i = 0; i < 100 && !moved.length && !bad.length; i++) await new Promise((ok) => setTimeout(ok, 10));   // signed() does not wait for the hand-over
  if (second) { await new Promise((ok) => setTimeout(ok, 150)); return { bad, noted, told, key: walletKeyOf(w.win.document.cookie), moved: moved.map((m) => JSON.parse(decodeURIComponent(m.split('#arena-handover=')[1]))) }; }
  if (stops) { assert.equal(moved.length, 0, 'nothing goes to a node'); return { bad, noted, told, moved }; }
  assert.deepEqual(bad, []);
  const inFrame = page.frame(); if (inFrame) { assert.equal(moved.length, 0, 'the login page stays'); moved.push(inFrame.src); }
  assert.equal(moved.length, 1, 'moved once');
  const url = decodeURIComponent(moved[0]), handover = JSON.parse(decodeURIComponent(moved[0].split('#arena-handover=')[1]));
  return { url, handover, told, noted, kept, key: walletKeyOf(w.win.document.cookie), framed: !!inFrame, raw: moved[0], page, ctx };
}
// a secret in any of the forms it could be written in: hex in either case, base64 (its middle, whatever stands before it), and as numbers
const forms = (hexed) => { const b = Buffer.from(hexed, 'hex'); return [hexed, hexed.toUpperCase(), b.toString('base64').slice(0, 40), b.toString('base64url').slice(0, 40), [...b].join(',')]; };

const PLAYER = Buffer.from(pageCurve.pointX(identitySecretFor(Uint8Array.from(Buffer.from(SEED, 'hex'))))).toString('hex');   // his public key, as the wallet frame says it at its hello

test('#5086 the login page really run with the pocket on: neither the seed nor the NWC string is anywhere in what goes to the node, only the sealed wallet', async () => {
  const { url, handover, key } = await leaves({ flag: true, node: true });
  for (const f of [...forms(SEED), ...forms(SECRET), 'nostr+walletconnect', key]) assert.ok(!url.includes(f), `the address to the node holds ${f.slice(0, 24)}`);
  assert.equal(handover.pocket, 1); assert.ok(!('seed' in handover) && !('nwc' in handover), Object.keys(handover).join(' '));
  const inside = await openSealedWallet(key, handover.walletSealed);
  assert.deepEqual([inside.seed, inside.nwc, inside.federation], [SEED, NWC, 'fed1invite'], 'sealed under the key that stays in the login page\'s cookie');
});

test('#5414 the way \'stage\': the same page in a frame, the login page stays, no secret in it, and the place this node named; a wallet without a pocket moves as before', async () => {
  const place = { origin: 'https://seat1.example', search: '?game=next-block' };
  const { framed, url, handover, key, raw } = await leaves({ flag: true, node: true, way: 'stage', place });
  assert.equal(framed, true); assert.match(raw, /^https:\/\/seat1\.example\/site\/verify-sw\.html\?h=[0-9a-f]{64}#arena-handover=/);
  for (const f of [...forms(SEED), ...forms(SECRET), 'nostr+walletconnect', key]) assert.ok(!url.includes(f), `the frame's address holds ${f.slice(0, 24)}`);
  assert.equal(handover.pocket, 1); assert.ok(!('seed' in handover) && !('nwc' in handover)); assert.equal(handover.search, '?game=next-block');
  assert.ok(!('search' in (await leaves({ flag: true, node: true, way: 'stage', place: { ...place, origin: 'https://seat2.example' } })).handover), 'another node\'s place');
  const old = await leaves({ flag: true, node: true, way: 'stage', word: 'new-chrome', chromium: false, relay: 'none' }); assert.equal(old.framed, false); assert.equal(old.handover.seed, SEED);
});

test('#5414 without that way nothing is different: it moves, and the hand-over is the one of before, byte for byte', async () => {
  for (const way of [undefined, 'move', 'Stage']) {
    const { framed, raw, handover } = await leaves({ flag: true, node: true, way, place: { origin: 'https://seat1.example', search: '?a=1' } }), { walletSealed, selfHash, ...rest } = handover;
    assert.equal(framed, false); assert.match(walletSealed, /^v1\./); assert.match(selfHash, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(rest), JSON.stringify({ alt: {}, federation: 'fed1invite', pocket: 1, pocketPlayer: PLAYER, welcome: true, list: 'list', release: 'v', bundle: 'b1', node: '11'.repeat(32), nodes: [{ node: '11'.repeat(32), endpoint: 'https://seat1.example', keep: true }],   // `keep`: the node he chose (#8415)
      back: 'https://arena-verify.github.io/login.html?net=testnet', wallet: 'https://arena-verify.github.io/wallet.html', login: 'https://arena-verify.github.io/login.html?net=testnet' }));
    assert.equal(raw, `https://seat1.example/site/verify-sw.html?h=${createHash('sha256').update(encodeURIComponent(JSON.stringify(handover))).digest('hex')}#arena-handover=${encodeURIComponent(JSON.stringify(handover))}`);
  }
});

test('#7094 no federation named just now: the wallet goes on with the one it was last handed over with, else with the one only an unproven record speaks against, a pocket or not', async () => {
  for (const flag of [false, true]) {
    const at = async (o) => { const { handover, key } = await leaves({ flag, node: true, ...o }); return [handover.federation, flag ? (await openSealedWallet(key, handover.walletSealed)).federation : handover.federation]; }, kept = {};
    assert.deepEqual(await at({ kept }), ['fed1invite', 'fed1invite']);
    assert.deepEqual(await at({ kept, fed: null, held: 'fed1held' }), ['fed1invite', 'fed1invite'], `its own, pocket ${flag}`);
    assert.deepEqual(await at({ fed: null, held: 'fed1held' }), ['fed1held', 'fed1held'], `a wallet never handed over, pocket ${flag}`);
    assert.equal((await at({ fed: null }))[0], undefined, 'nothing known: none, as before');
  }
});

test('#5086 the login page really run without a pocket: the seed and the NWC string go as before', async () => {
  for (const o of [{ flag: false, node: true }]) {
    const { handover } = await leaves(o);
    assert.equal(handover.seed, SEED, JSON.stringify(o)); assert.equal(handover.nwc, NWC); assert.ok(!('pocket' in handover) && !('walletSealed' in handover));
  }
});

test('#7202 the federation a wallet is handed over with: the one it began with while that takes deposits, then the new one with the old beside it', async () => {
  const { fromHex } = await import('../../arena-protocol/src/hash.js'), A = 'aa'.repeat(32), B = 'bb'.repeat(32), idOf = (i) => fromHex(i.slice(2, 66)), a = `i:${A}`, b = `i:${B}`, a2 = `i:${A}+more`;
  const open = [{ federation: A, invite: a2, status: 'OPEN' }, { federation: B, invite: b, status: 'OPEN' }], of = (o) => mainFederation({ idOf, open, ...o });
  assert.deepEqual(of({ pick: b }), { federation: b, before: null, keep: b }, 'a new wallet: where new money goes');
  assert.deepEqual(of({ kept: a, pick: b }), { federation: a2, before: null, keep: a2 }, 'it stays, by the invite of today');
  assert.deepEqual(of({ kept: a, pick: a2 }), { federation: a2, before: null, keep: a2 });
  assert.deepEqual(of({ kept: a, pick: b, takes: (f) => f !== A }), { federation: b, before: a2, keep: a2 }, 'it takes no new money: the frame empties it first');
  assert.deepEqual(of({ kept: a, pick: b, open: [{ ...open[0], status: 'DRAINING' }, open[1]] }), { federation: b, before: a2, keep: a2 });
  assert.deepEqual(of({ kept: a, pick: b, open: [open[1]] }), { federation: b, before: a, keep: a, missed: true }, 'not named this once');
  assert.deepEqual(of({ kept: a, pick: b, open: [open[1]], missedMs: 8 * 86_400_000 }), { federation: b, before: null, keep: b }, 'nobody named it for a week');
  const kv = new Map(), store = { get: (k) => kv.get(k) ?? null, set: (k, v) => kv.set(k, v) }, at = (nowMs, feds) => keptFederation({ store, print: 'p', pick: b, open: feds, idOf, takes: () => true, nowMs }); at(1, [open[1]]); kv.clear();
  assert.equal(keptFederation({ store, print: 'q', pick: a, open, idOf, takes: () => true }).elsewhere, true, 'not known here, and there are two'); assert.equal(keptFederation({ store, print: 'q', pick: a, open, idOf, takes: () => true }).elsewhere, undefined, 'known from now on');
  assert.equal(keptFederation({ store, print: 'r', pick: a, open, idOf, takes: (f) => f === A }).elsewhere, undefined, 'one place only');
  keptFederation({ store, print: 'p', pick: a, open, idOf, nowMs: 1 }); assert.equal(at(2, [open[1]]).before, a2 && a); assert.equal(at(3, open).federation, a2, 'and named again, it is as before'); at(4, [open[1]]); assert.equal(at(5 + 7 * 86_400_000, [open[1]]).keep, b);
  assert.deepEqual(of({ kept: a, pick: null, open: [] }), { federation: a, before: null, keep: a }, 'nothing was read just now');
  assert.deepEqual(of({ kept: 'junk', pick: b, idOf: (i) => { if (i === 'junk') throw new Error('x'); return idOf(i); } }).federation, b);
});

const secrets = (url) => [...forms(SEED), ...forms(SECRET), NWC].filter((x) => url.includes(x));
test('#6586 the login page really run with the pocket on at a node whose rounds no pocket can pay: on to a node that has them, and never the seed', async () => {
  const [a, b, c, d] = ['22', '33', '44', '55'].map((x) => x.repeat(32));
  const on = await leaves({ flag: true, node: false, others: { [a]: 'none', [b]: 'bad', [c]: 'fits' } }); assert.ok(on.url.startsWith('https://44.example/site/verify-sw.html'), on.url.slice(0, 60)); assert.deepEqual([on.handover.pocket, on.handover.free, on.handover.node, secrets(on.url)], [1, undefined, c, []]);
  for (const others of [{}, { [a]: 'none', [b]: 'bad' }, { [a]: 'none', [b]: 'none', [c]: 'none', [d]: 'fits' }]) { const r = await leaves({ flag: true, node: false, others }); assert.ok(r.url.startsWith('https://seat1.example/')); assert.deepEqual([r.handover.pocket, r.handover.free, !!r.handover.walletSealed, 'seed' in r.handover, secrets(r.url)], [1, 'norounds', true, false, []]); }
});
// kanban #8110: in the stage a reload stays at the node this tab showed last - the pocket and the running round lie at that node's address
test('#8110 the login page really run on the stage: the kept node without a fitting round is not left; with nothing kept, another kept, or no stage, as before', async () => {
  const [a, other] = ['44', '99'].map((x) => x.repeat(32)), here = '11'.repeat(32);
  const run = async ({ kept, way = 'stage', unread = false }) => {
    const looked = [];
    const r = await leaves({ flag: true, node: false, way, others: { [a]: 'fits' }, tune: (c) => {
      c.stage = { ...c.stage, nodeKept: () => (kept ? { node: kept, endpoint: 'https://seat1.example' } : null) };
      const look = c.pocketNodeElsewhere; c.pocketNodeElsewhere = (x) => { looked.push(1); return look(x); };
      if (unread) { const ask = c.pocketForNode; c.pocketForNode = async (x) => (x.base === 'https://seat1.example' ? { on: false, why: 'the node lists no round' } : ask(x)); }
    } });
    return { at: new URL(r.url.split('#')[0]).host, free: r.handover.free, node: r.handover.node, looked: looked.length, seed: 'seed' in r.handover };
  };
  const stayed = { at: 'seat1.example', free: 'norounds', node: here, looked: 0, seed: false };
  assert.deepEqual(await run({ kept: here }), stayed);
  assert.deepEqual(await run({ kept: here, unread: true }), stayed, 'its list did not read');
  for (const [why, how] of [['nothing kept', { kept: null }], ['another node picked by hand', { kept: other }], ['no stage', { kept: here, way: 'move' }]]) {
    const r = await run(how);
    assert.deepEqual([r.at, r.node, r.looked], ['44.example', a, 1], why);
  }
});

test('#5414 the switch: one word for the test network alone; paused is the way back, with the wallet at the login page and no seed to a node', async () => {
  assert.deepEqual(Object.keys(POCKET_SWITCH), ['testnet4'], 'mainnet has none'); assert.equal(POCKET_SWITCH.testnet4, 'new-chrome', 'new wallets in Chrome, and those that run on a pocket already');
  const flag = (word, search = '', testnet = true) => pocketFlag({ search, store: kv(), testnet, word }); for (const w of POCKET_WORDS) assert.equal(flag(w, '?pocket=1', false), false, `never on mainnet: ${w}`);
  assert.deepEqual([flag('asked'), flag('asked', '?pocket=1'), flag('on'), flag('paused'), flag('on', '?pocket=0'), flag('something')], [false, true, true, true, true, false], 'no address takes it back (#7483)');
  const r = await leaves({ flag: true, node: true, word: 'paused', runs: '1' }); assert.deepEqual([r.handover.pocket, r.handover.free, !!r.handover.walletSealed, 'seed' in r.handover, secrets(r.url)], [1, 'paused', true, false, []]);
  assert.deepEqual(handoverWallet({ on: true, seedHex: SEED, free: 'a text of its own' }), { pocket: 1 });
});

test('#5414 new wallets in Chrome first: the switch looks at the wallet and the browser, and a wallet that runs on a pocket goes on with it', async () => {
  const p = (o) => pocketForWallet({ word: 'new-chrome', relay: 'none', ...o }); assert.deepEqual([p({}), p({ made: true }), p({ chromium: true }), p({ made: true, chromium: true }), p({ runs: true }), p({ asked: true })], [false, false, false, true, true, false]);
  for (const word of ['on', 'all-paused']) assert.equal(pocketForWallet({ word, relay: 'none' }), true); assert.equal(pocketForWallet({ word: 'asked', runs: true, made: true, chromium: true }), false);
  assert.deepEqual([isChromium({ userAgentData: { brands: [{ brand: 'Not A' }, { brand: 'Chromium' }] } }), isChromium({ userAgent: 'Chrome/140 Safari' }), isChromium({ userAgentData: { brands: [] } }), isChromium(undefined)], [true, false, false, false]);
  const fresh = await leaves({ flag: true, node: true, word: 'new-chrome', made: Date.now() }); assert.deepEqual([fresh.handover.pocket, 'seed' in fresh.handover], [1, false]);
  const older = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: false }); assert.deepEqual([older.handover.pocket, older.handover.seed], [undefined, SEED], 'as before the pocket');
});
test('#5414 a browser that does not know the wallet asks the relay before the seed goes to a node: it runs on a pocket, and no seed goes; one of before the switch goes on as it was, and is known here from then on', async () => {
  const got = async (o) => { const r = await leaves({ flag: true, node: true, ...o }); return [r.handover.pocket || 0, r.handover.free || '', 'seed' in r.handover, secrets(r.url).length > 0, r.told.join(), r.noted.join()]; };
  for (const [word, free] of [['new-chrome', ''], ['paused', 'paused']]) {
    for (const runs of [null, 'old']) assert.deepEqual(await got({ word, relay: 'runs', chromium: true, runs }), [1, free, false, false, 'asked true 3000,told', '1'], `${word} ${runs}`);
    // another browser: under new-chrome it is stopped; under paused it takes the wallet into a pocket, with its free games (no stop, no word of playing for sats)
    if (word === 'new-chrome') for (const runs of [null, 'old']) { const r = await leaves({ flag: true, node: true, word, relay: 'runs', chromium: false, runs, stops: true }); assert.deepEqual([r.bad.map((t) => /lives in the browser where you made it/.test(t)), r.noted, r.told], [[true], [], ['asked true 3000']], `${word} not Chromium ${runs}`); }
    else for (const runs of [null, 'old']) assert.deepEqual(await got({ word, relay: 'runs', chromium: false, runs }), [1, free, false, false, 'asked true 3000,told', '1'], `${word} not Chromium ${runs}`);
    for (const chromium of [true, false]) assert.deepEqual(await got({ word, relay: 'none', chromium }), [0, '', true, true, 'asked true 3000', 'old'], `${word}: a wallet of before the switch, Chromium ${chromium}`);
    assert.deepEqual(await got({ word, relay: null, runs: 'old' }), [0, '', true, true, 'asked true 3000', 'old'], 'the relay silent for once: as it was');
    assert.deepEqual(await got({ word, relay: 'none', runs: '1', tells: false }), [1, free, false, false, 'told', '1'], 'known here: nobody is asked, and nothing waits for the relay');
    assert.deepEqual(await got({ word, relay: null, made: Date.now() }), [1, free, false, false, 'told', '1']); assert.deepEqual((await got({ word, relay: null, made: Date.now(), chromium: false })).slice(0, 3), [0, '', true], 'made just now in another browser');
  }
  for (const [word, free] of [['on', ''], ['all-paused', 'paused']]) assert.deepEqual(await got({ word, relay: 'none', tells: false }), [1, free, false, false, 'told', '1'], word);
});
test('#5414 no answer moves nothing: a wallet not known here goes on as before the pocket, with nothing noted; a new one goes only once the relay keeps that it runs on a pocket', async () => {
  for (const word of ['new-chrome', 'paused']) {
    for (const chromium of [true, false]) { const r = await leaves({ flag: true, node: true, word, relay: null, chromium }); assert.deepEqual([r.handover.pocket, r.handover.seed, r.noted, r.told], [undefined, SEED, [], ['asked true 3000']]); }
    for (const o of [{ made: Date.now() }, { runs: 'new' }]) { const r = await leaves({ flag: true, node: true, word, tells: false, stops: true, ...o }); assert.deepEqual([r.bad, r.noted], [['We could not set up your wallet just now. Try again in a moment.'], ['new']]); }
    const again = await leaves({ flag: true, node: true, word, runs: 'new', relay: 'none' }); assert.deepEqual([again.handover.pocket, 'seed' in again.handover, again.noted], [1, false, ['1']], 'made here, stopped, tried again: never an old one');
  }
});
test('#5414 the relay asked for a wallet: again until the time is over, and written once', async () => {
  const { pocketWord } = await import('../src/wallet-point.js'), { pageCurve } = await import('../src/page-curve.js'), seed = new Uint8Array(32).fill(7), kept = []; let opened = 0, deaf = 2, writes = 0;
  const S = class { constructor() { opened += 1; const no = deaf-- > 0; setTimeout(() => (no ? this.onerror && this.onerror() : this.onopen && this.onopen()), 0); } close() {} send(t) { const m = JSON.parse(t), say = (x) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify(x) }), 0); if (m[0] === 'EVENT') { writes += 1; kept.push(m[1]); say(['OK', m[1].id, true, '']); } else { for (const e of kept) say(['EVENT', m[1], e]); say(['EOSE', m[1]]); } } };
  const w = pocketWord({ curve: pageCurve, WebSocketImpl: S }); assert.equal(await w.says(seed), 'none', 'the third try'); assert.equal(opened, 3); deaf = 99; assert.equal(await w.says(seed, 1500), null); assert.equal(await w.tell(seed, 300), false);
  deaf = 0; assert.equal(await w.tell(seed), true); assert.equal(await w.tell(seed), true); assert.equal(writes, 1); assert.equal(await w.says(seed), 'runs');
});

test('#6714 one node with a very long address, or very many nodes, does not keep the wallet shut: they are left out of what is sealed', async () => {
  const key = '5c'.repeat(32), good = { node: '11'.repeat(32), endpoint: 'https://seat1.example' }, long = { node: '22'.repeat(32), endpoint: `https://${'a'.repeat(20000)}.example` };
  const w = await openSealedWallet(key, await sealWallet(key, { seed: SEED, nodes: [long, good], federation: 'fed1x' }));
  assert.ok(w, 'it opens'); assert.deepEqual([w.seed, w.federation, w.nodes], [SEED, 'fed1x', [good]]);
  const many = Array.from({ length: 300 }, (_, i) => ({ node: i.toString(16).padStart(64, '0'), endpoint: `https://seat${i}.example/${'b'.repeat(i ? 60 : 10)}` }));
  const m = await openSealedWallet(key, await sealWallet(key, { seed: SEED, nodes: many })); assert.ok(m && m.nodes.length > 20, 'many of them stay'); assert.equal(m.nodes[0].node, many[0].node);
  await assert.rejects(sealWallet(key, { seed: SEED, nwc: 'n'.repeat(20000) }), /too long/, 'what cannot be left out is said');
});

test('#5414 the relay decides for a wallet without a note, in Chromium too: runs takes a pocket there and stops another browser, nothing there goes on as before, and so does no answer, with nothing noted', async () => {
  const asked = [], go = (o) => walletSays({ word: 'new-chrome', says: async () => { asked.push(1); return o.relay; }, tell: async () => false, ...o });
  assert.deepEqual(await go({ chromium: true, relay: 'runs' }), { on: true, note: '1' });
  for (const chromium of [true, false]) {
    assert.deepEqual(await go({ chromium, relay: 'none' }), { on: false, note: 'old' }, String(chromium));
    assert.deepEqual(await go({ chromium, relay: null }), { on: false, note: null }, String(chromium));
  }
  assert.match((await go({ chromium: false, relay: 'runs' })).stop, /lives in the browser where you made it/);
  const { handover } = await leaves({ flag: true, node: true, word: 'new-chrome', relay: 'none', chromium: true }); assert.deepEqual([handover.pocket, handover.seed], [undefined, SEED]);
  asked.length = 0; assert.deepEqual(await go({ word: 'asked', chromium: true, relay: 'none' }), { on: false, note: null }); assert.equal(asked.length, 0, 'with the switch at asked nothing is different');
});

test('#5414 under new-chrome a browser that is not Chromium is told to open a wallet that runs on a pocket where it was made', async () => {
  const stop = 'This wallet lives in the browser where you made it (Chrome, Edge or Brave on a computer or Android). Open it there to play for sats.';
  let asked = 0, told = 0;
  const go = (o) => walletSays({ word: 'new-chrome', chromium: false, note: null, says: async () => { asked += 1; return 'runs'; }, tell: async () => { told += 1; return true; }, ...o });
  // not known here, or called old here before: the relay says it runs on a pocket - no pocket in this browser, no seed to a node, nothing noted and nothing told
  for (const note of [null, 'old']) assert.deepEqual(await go({ note }), { stop }, String(note));
  assert.deepEqual([asked, told], [2, 0]);
  const page = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: false, relay: 'runs', stops: true });
  assert.deepEqual([page.bad, page.noted, page.told], [[stop], [], ['asked true 3000']], 'the login page as it runs: nothing goes to a node');
  // every other answer as before
  assert.deepEqual(await go({ says: async () => 'none' }), { on: false, note: 'old' });
  assert.deepEqual(await go({ says: async () => { throw new Error('the relay is down'); } }), { on: false, note: null });
  assert.deepEqual(await go({ note: '1' }), { on: true, note: '1' });
  assert.deepEqual(await go({ asked: true }), { stop }, '?pocket=1 counts for nothing here');
  asked = 0; assert.deepEqual(await go({ chromium: true }), { on: true, note: '1' }); assert.equal(asked, 1, 'Chromium asks too, and takes it into a pocket');
  // the stop belongs to new-chrome alone
  assert.deepEqual(await go({ word: 'paused' }), { on: true, note: '1' });
});

test('#5414 a wallet that runs on its node, signed in with Chrome: the relay is asked, says never, and it goes on as before - no pocket, nothing told to the relay, note old', async () => {
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: true, relay: 'none' });
  assert.deepEqual([r.handover.pocket, r.handover.seed, r.told, r.noted], [undefined, SEED, ['asked true 3000'], ['old']]);
});
test('#5414 a wallet made in another browser, opened once in Chrome: nothing is told to the relay, and the other browser still opens it', async () => {
  let relay = 'none', tells = 0;
  const says = async () => relay, tell = async () => { tells += 1; relay = 'runs'; return true; }, go = (o) => walletSays({ word: 'new-chrome', says, tell, ...o });
  const made = await go({ made: true, chromium: false }), again = await go({ note: made.note, chromium: false });
  const chrome = await go({ chromium: true });
  const back = await go({ note: again.note, chromium: false });
  assert.deepEqual([chrome, back, tells], [{ on: false, note: 'old' }, { on: false, note: 'old' }, 0]);
});
test('#5414 Chrome, a wallet it has no note of, the relay says runs: a pocket', async () => {
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: true, relay: 'runs' });
  assert.deepEqual([r.handover.pocket, 'seed' in r.handover, secrets(r.url), r.told, r.noted], [1, false, [], ['asked true 3000', 'told'], ['1']]);
});
test('#5414 Chrome, no note, the relay does not answer: it goes on as before, no pocket, nothing noted', async () => {
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: true, relay: null });
  assert.deepEqual([r.handover.pocket, r.handover.seed, r.noted, r.told], [undefined, SEED, [], ['asked true 3000']]);
});

// a second sign-in while the first is still checked (the form stays open): what leaves is never the second wallet on the first one's answer
const B = 'ef'.repeat(32), twice = (relay) => { let free; const wait = new Promise((ok) => { free = ok; }); return { seed: B, relay, wait, free: () => free(), go: true, done: false }; };
for (const chromium of [true, false]) test(`#5414 redirect: A (old) is being checked, B (relay says runs) is signed in meanwhile, Chromium ${chromium}: B's seed goes to no node`, async () => {
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', relay: 'none', chromium, second: twice('runs') });
  assert.deepEqual(r.moved.filter((m) => m.seed === SEED), [], 'nothing is handed over by the run of a wallet no longer signed in');
  assert.ok(!r.moved.some((m) => m.seed === B), 'the seed of a wallet that runs on a pocket went to the node');
});

// the mirror: A runs on a pocket, B (old) is signed in while A is checked: no pocket is sealed and nothing is handed over by A's run
test('#5414 redirect: A (runs on a pocket) is being checked, B (old) is signed in meanwhile: A\'s run seals no pocket and hands nothing over', async () => {
  const second = twice('none'); second.go = false;
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', relay: 'runs', second });
  assert.deepEqual(r.moved, [], 'nothing goes to a node, neither sealed nor bare');
  assert.ok(!r.key, 'no wallet was sealed');
});

test('#5414 an old wallet opened once with ?pocket=1 in Firefox still opens in Safari', async () => {
  let relay = 'none', tells = 0;
  const says = async () => relay, tell = async () => { tells += 1; relay = 'runs'; return true; };
  const first = await walletSays({ word: 'new-chrome', asked: true, chromium: false, says, tell });
  assert.deepEqual([first, tells, relay], [{ on: false, note: 'old' }, 0, 'none'], 'no pocket, no note 1, nothing told to the relay');
  assert.deepEqual(await walletSays({ word: 'new-chrome', note: 'old', chromium: false, says, tell }), { on: false, note: 'old' });
});

for (const word of ['new-chrome', 'paused']) test(`#5414 ?pocket=1 under ${word} gives the same answer as without it, in all cells`, async () => {
  const cell = async (o) => { const calls = []; const says = await walletSays({ word, ...o, says: async (ms) => { calls.push(`says ${ms}`); return o.relay; }, tell: async () => { calls.push('tell'); return o.tells; } }); return [says, calls]; };
  for (const chromium of [true, false]) for (const made of [false, true]) for (const note of [null, 'old', 'new', '1']) for (const relay of ['runs', 'none', null]) for (const tells of [true, false]) {
    const o = { chromium, made, note, relay, tells };
    assert.deepEqual(await cell({ ...o, asked: true }), await cell(o), JSON.stringify(o));
    assert.equal(pocketForWallet({ word, chromium, made, relay, runs: note === '1' || note === 'new', asked: true }), pocketForWallet({ word, chromium, made, relay, runs: note === '1' || note === 'new' }), JSON.stringify(o));
  }
});

test('#5414 the relay is silent, no note: the wallet goes on as today, nothing is noted, and it was asked with the short wait', async () => {
  for (const word of ['new-chrome', 'paused']) for (const chromium of [true, false]) {
    for (const says of [async () => null, async () => { throw new Error('the relay is down'); }]) {
      const waits = []; let tells = 0;
      const got = await walletSays({ word, chromium, says: (ms) => { waits.push(ms); return says(); }, tell: async () => { tells += 1; return true; } });
      assert.deepEqual([got, waits, tells], [{ on: false, note: null }, [3000], 0], `${word} Chromium ${chromium}`);
    }
    const r = await leaves({ flag: true, node: true, word, chromium, relay: null });
    assert.deepEqual([r.handover.pocket, r.handover.seed, r.noted, r.told], [undefined, SEED, [], ['asked true 3000']], `${word} Chromium ${chromium}: the login page as it runs`);
  }
});

test('#5414 the relay is silent, note old: as today, and the note stays', async () => {
  for (const word of ['new-chrome', 'paused']) for (const chromium of [true, false]) {
    const waits = []; let tells = 0;
    const got = await walletSays({ word, chromium, note: 'old', says: async (ms) => { waits.push(ms); return null; }, tell: async () => { tells += 1; return true; } });
    assert.deepEqual([got, waits, tells], [{ on: false, note: 'old' }, [3000], 0], `${word} Chromium ${chromium}`);
    const r = await leaves({ flag: true, node: true, word, chromium, relay: null, runs: 'old' });
    assert.deepEqual([r.handover.pocket, r.handover.seed, r.noted, r.told], [undefined, SEED, ['old'], ['asked true 3000']], `${word} Chromium ${chromium}: the login page as it runs`);
  }
});

// "MADE NOW" BELONGS TO ONE WALLET (kanban #5414): the mark of a create counts for the wallet it was set for and for no other
const BB = Uint8Array.from(Buffer.from('ef'.repeat(32), 'hex'));
const SIGNED = cut('  const signed = async (s, how', '\n  // EVERY STEP OF A SIGN-IN');
const signing = (c) => { c.nostrIn = null; c.seedMade = null; c.madeAgain = false; c.rememberKv = null; c.redirectMode = true; c.setTimeout = setTimeout; c.console = console; };

test('C3-1 an old wallet is not made now by another wallet\'s create', async () => {
  // old A signs in, a create of B ends while signed() waits for the unlock
  const r = await leaves({ flag: true, node: true, word: 'new-chrome', tune: (c) => { signing(c); c.A = c.seed; c.seed = null; c.unlock = new Promise((ok) => setTimeout(() => { c.newWalletMs = Date.now(); c.seedMade = BB; ok(); }, 20)); }, code: `${SIGNED}\nsigned(A, 'x', unlock)` });
  assert.deepEqual([r.handover.pocket, r.noted, r.told], [undefined, ['old'], ['asked true 3000']]);
});

test('C3-2 an old wallet is not sealed with another wallet\'s mark', async () => {
  // A runs on a pocket, a create of B ends during A's checks; the real takeNewWallet of the page
  let got = null, page = null;
  await leaves({ flag: true, node: true, word: 'new-chrome', relay: 'runs', tune: (c) => { page = c; signing(c); const p = c.pocket.prepare; c.pocket = { ...c.pocket, prepare: (o) => { got = o; return p(o); } };
    c.federationForHandover = async () => { await new Promise((ok) => setTimeout(ok, 20)); c.newWalletMs = Date.now(); c.seedMade = BB; return 'fed1invite'; };
    vm.runInContext(cut('const takeNewWallet = ', '\n').replace('const takeNewWallet', 'takeNewWallet'), c); } });
  assert.equal(got.made, undefined);
  assert.ok(page.newWalletMs > 0, 'the mark of B is left for B');
  // for the wallet it was set for: taken once, and nothing after a quarter of an hour
  const take = () => vm.runInContext('takeNewWallet(seedMade)', page);
  assert.deepEqual([typeof take().made, page.newWalletMs, take().made], ['number', 0, undefined]);
  page.newWalletMs = Date.now() - 900001;
  assert.deepEqual([take().made, page.newWalletMs], [undefined, 0]);
});

test('C3-3 the wallet of an earlier press that this page made is made now', async () => {
  // create pressed again after a failed press: the create finds the earlier press's wallet (made.seed); Chromium
  const again = (wordsMade) => leaves({ flag: true, node: true, word: 'new-chrome', tune: (c) => { signing(c); c.made = { seed: c.seed, nwc: null }; c.madeMs = Date.now(); c.w = { seed: BB, words: [] }; c.wordsMade = wordsMade; },
    code: `${SIGNED}\nconst showWords = (s) => signed(s, 'Account created.');\n${cut('if (!made.seed) { newWalletMs = madeMs', '\n    } catch (e) { stateBad')}` });
  const r = await again(new Map([[SEED, ['x']]]));
  assert.deepEqual([r.handover.pocket, 'seed' in r.handover, r.noted], [1, false, ['1']]);
  // one this page load did not make goes on as before
  const old = await again(new Map());
  assert.deepEqual([old.handover.pocket, old.handover.seed, old.noted], [undefined, SEED, ['old']]);
});

// A WALLET FOUND AGAIN BY A SECOND PRESS may have been used elsewhere since the failed press (kanban #5414): the page's own lines from that press on, in Chromium
const resumed = (o, more = () => {}) => leaves({ flag: true, node: true, word: 'new-chrome', ...o, tune: (c) => { signing(c); c.made = { seed: c.seed, nwc: null }; c.madeMs = Date.now(); c.w = { seed: BB, words: [] }; c.wordsMade = new Map([[SEED, ['x']]]); more(c); },
  code: `${SIGNED}\nconst showWords = (s) => signed(s, 'Account created.');\n${cut('// kanban #6115: the wallet of an earlier press', '\n    } catch (e) { stateBad')}` });

test('C4-1 a wallet found again that this browser notes as running elsewhere is asked for at the relay, not made now', async () => {
  const r = await resumed({ runs: 'old' });
  assert.deepEqual([r.handover.pocket, r.handover.seed, r.told], [undefined, SEED, ['asked true 3000']]);
});

test('C4-2 a wallet found again is never sealed as new', async () => {
  let got = null;
  const r = await resumed({}, (c) => { const p = c.pocket.prepare; c.pocket = { ...c.pocket, prepare: (o) => { if (o) got = o; return p(o); } }; vm.runInContext(cut('const takeNewWallet = ', '\n').replace('const takeNewWallet', 'takeNewWallet'), c); });
  assert.ok(got, 'a pocket was sealed');
  assert.deepEqual([got.made, r.handover.pocket], [undefined, 1]);
});

test('#5414 a second wallet signs in while the pocket of the first is sealed: the first one\'s run stops there', async () => {
  const said = [];
  const r = await leaves({ flag: true, node: true, stops: true, tune: (c) => { c.stateOk = (t) => said.push(t); const p = c.pocket.prepare; c.pocket = { ...c.pocket, prepare: async (o) => { const pr = await p(o); c.seed = BB; return pr; } }; } });
  assert.deepEqual([r.moved, said.filter((t) => /All good/.test(t))], [[], []], 'nothing leaves, and no hand-over is announced over the second wallet');
});

test('#5414 a second wallet signs in while the hand-over is hashed: nothing of the first one leaves', async () => {
  let hashed = 0;
  const r = await leaves({ flag: true, node: true, stops: true, tune: (c) => { const h = c.sha256; c.sha256 = async (b) => { if (new TextDecoder().decode(b).startsWith('%7B')) { hashed++; c.seed = BB; } return h(b); }; } });
  assert.deepEqual([hashed, r.moved], [1, []]);
});

// kanban #5414: THE SAFARI WORD (POCKET_STAGE, 'on'). With it a browser that can show the lobby in a frame of the login page counts like Chrome, under the same switch word; without it that browser is as every other one
const winOf = ({ brands = null, origins = true, proto = 'https:', sw = true, locks = { request() {} } } = {}) => ({ location: { protocol: proto, ...(origins ? { ancestorOrigins: { length: 0 } } : {}) }, navigator: { ...(brands ? { userAgentData: { brands: brands.map((brand) => ({ brand })) } } : {}), ...(sw ? { serviceWorker: {} } : {}), ...(locks ? { locks } : {}) } });
test('#5414 canStage: https, ancestorOrigins, a service worker, Web Locks and not Chromium - asked of the browser, never of its name', () => {
  assert.equal(VP.canStage(winOf()), true, 'as Safari');
  assert.deepEqual([winOf({ brands: ['Chromium'] }), winOf({ origins: false }), winOf({ proto: 'http:' }), winOf({ sw: false }), {}, undefined, winOf({ locks: null }), winOf({ locks: {} })].map((w) => VP.canStage(w)), [false, false, false, false, false, false, false, false]);
});
test('#5414 the Safari word is on, and no switch word brings it: `stage` alone makes a browser count like Chrome for a new wallet', () => {
  assert.equal(VP.POCKET_STAGE, 'on'); assert.ok(!POCKET_WORDS.includes('new')); assert.equal(pocketFlag({ search: '', store: kv(), testnet: true, word: 'new' }), false);
  const p = (word, o) => pocketForWallet({ word, relay: 'none', ...o });
  assert.deepEqual([p('new-chrome', { made: true, stage: true }), p('new-chrome', { made: true }), p('new-chrome', { made: true, chromium: true }), p('paused', { made: true, stage: true }), p('asked', { made: true, stage: true }), p('new-chrome', { stage: true }), p('new-chrome', { runs: true }), p('new-chrome', { relay: 'runs' })], [true, false, true, true, false, false, true, true]);
});
test('#5414 a browser that can run the frame: a new wallet goes on a pocket and no seed leaves, at the next sign-in without asking the relay; one not known here is asked for, as in Chrome', async () => {
  const asked = [], go = (o) => walletSays({ word: 'new-chrome', stage: true, says: async (ms) => { asked.push(ms); return o.relay; }, tell: async () => true, ...o });
  const first = await go({ made: true, relay: null }); assert.deepEqual(first, { on: true, note: '1' });
  assert.deepEqual(await go({ note: first.note, relay: null }), { on: true, note: '1' }); assert.equal(asked.length, 0, 'nobody is asked');
  for (const note of [null, 'old']) for (const relay of ['none', null, 'runs']) assert.deepEqual(await go({ note, relay }), await go({ note, relay, stage: false, chromium: true }), `as Chrome: ${note} ${relay}`);
  assert.deepEqual(await go({ relay: 'runs' }), { on: true, note: '1' }); assert.deepEqual(await go({ relay: 'none' }), { on: false, note: 'old' }); assert.deepEqual(await go({ relay: null }), { on: false, note: null });
  assert.ok(asked.every((ms) => ms === 3000));
  assert.ok(!('seed' in handoverWallet({ on: first.on, seedHex: SEED })));
  assert.deepEqual(await go({ made: true, tell: async () => false }), { stop: 'We could not set up your wallet just now. Try again in a moment.', note: 'new' });
});
test('#5414 neither way here: a wallet that runs on a pocket reads which browser to use, the relay is not written; with the frame way it opens', async () => {
  let told = 0; const go = (o) => walletSays({ word: 'new-chrome', chromium: false, stage: false, says: async () => 'runs', tell: async () => { told += 1; return true; }, ...o });
  for (const note of [null, 'old']) assert.match((await go({ note })).stop, /lives in the browser where you made it/, `note ${note}`);
  assert.equal(told, 0, 'the relay is not written');
  for (const note of ['1', 'new']) assert.deepEqual(await go({ note }), { on: true, note: '1' }, `it ran on a pocket here: ${note}`);
  for (const note of [null, 'old']) assert.deepEqual(await go({ note, stage: true }), { on: true, note: '1' }, 'the frame way');
  assert.deepEqual(await go({ chromium: true }), { on: true, note: '1' }, 'Chrome');
  assert.deepEqual(await go({ word: 'paused' }), { on: true, note: '1' }, 'as today: paused');
});
test('#8110 the way \'stage\' hands the frame a pocket seed kept at the login page: made once, never the wallet\'s, and the same one again after a quit', async () => {
  const kept = {}, first = await leaves({ flag: true, node: true, way: 'stage', kept });
  assert.equal(first.framed, true);
  assert.match(first.handover.pocketSeed, /^[0-9a-f]{64}$/); assert.notEqual(first.handover.pocketSeed, SEED);
  assert.ok(!('pocketAgain' in first.handover), 'a new pocket is not recovered');
  assert.ok(!('seed' in first.handover) && !('nwc' in first.handover));
  const lists = Object.keys(kept).filter((k) => k.startsWith(STAGE_POCKET_KEY) && !k.endsWith('.tab'));
  assert.equal(lists.length, 1, 'one list, for this player at this node'); assert.ok(kept[lists[0]].includes(first.handover.pocketSeed), 'kept before it is handed over');
  // the address of the frame is the hash of the hand-over: the pocket's seed is in the fragment only, as every hand-over
  assert.ok(!first.raw.split('#')[0].includes(first.handover.pocketSeed));
  // a quit: a new page and a new tab, the same store. The kept pocket is taken again and said to be one to recover
  const again = await leaves({ flag: true, node: true, way: 'stage', kept });
  assert.equal(again.handover.pocketSeed, first.handover.pocketSeed); assert.equal(again.handover.pocketAgain, true);
  // a browser that moves to the node (no stage) gets no pocket seed from the login page
  const moves = await leaves({ flag: true, node: true, kept: {} }); assert.equal(moves.framed, false); assert.ok(!('pocketSeed' in moves.handover));
  // no locks in this browser: nothing is framed and nothing leaves
  const none = await leaves({ flag: true, node: true, way: 'stage', stops: true, tune: (c) => { c.navLocks = () => null; } });
  assert.equal(none.bad.length, 1); assert.match(none.bad[0], /could not be opened here/);
});
// a wallet with `n` pockets kept at one node, and the browser quit: the list this very page writes, one tab after the other
async function severalPockets(n) {
  const kept = {}, seeds = [], locks = new Set(), one = { request: async (name, o, fn) => { if (o.ifAvailable && locks.has(name)) return fn(null); if (o.ifAvailable) locks.add(name); return fn({ name }); } };
  for (let i = 0; i < n; i++) seeds.push((await leaves({ flag: true, node: true, way: 'stage', kept, tune: (c) => { c.navLocks = () => one; } })).handover.pocketSeed);
  assert.equal(new Set(seeds).size, n);
  return { kept, seeds };
}
const TAB_POCKET = 'arena.login.stage.pocket.tab';
test('#8110 after a quit the frame is handed every other pocket kept at this node too, with the player key the wallet frame itself says; only in the stage, only when there are some', async () => {
  const { kept, seeds } = await severalPockets(3), r = await leaves({ flag: true, node: true, way: 'stage', kept });
  assert.equal(r.framed, true); assert.deepEqual([r.handover.pocketSeed, r.handover.pocketMore], [seeds[0], seeds.slice(1)]);
  // the key wallet-page.js makes of the same seed (its line is read here, so that the two stay one)
  const line = /secret = (identitySecretFor\(seed\));\s*const identity = \{ pubkey: (pageCurve\.pointX\(secret\))/.exec(readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8')); assert.ok(line);
  assert.equal(r.handover.pocketPlayer, Buffer.from(pageCurve.pointX(identitySecretFor(Uint8Array.from(Buffer.from(SEED, 'hex'))))).toString('hex'));
  assert.ok(!('seed' in r.handover) && !('nwc' in r.handover) && !r.raw.includes(SEED)); assert.ok(!seeds.some((s) => r.raw.split('#')[0].includes(s)), 'in the fragment only');
  // no `pocketMore` is handed without others; the player's key goes with every pocket (kanban #8306, #8379)
  for (const o of [{ way: 'stage', kept: {} }, { kept }]) { const x = await leaves({ flag: true, node: true, ...o }); assert.ok(!('pocketMore' in x.handover)); assert.equal(x.handover.pocketPlayer, r.handover.pocketPlayer); }
});
test('#8379 the login page names the player of every pocket, by his public key alone; a wallet that goes without a pocket is not named', async () => {
  for (const o of [{}, { way: 'stage' }, { word: 'new-chrome', made: Date.now() }]) assert.equal((await leaves({ flag: true, node: true, ...o })).handover.pocketPlayer, PLAYER);
  assert.ok(!('pocketPlayer' in (await leaves({ flag: false, node: true })).handover));
});

test('#8110 the lobby\'s own rule: a pocket handed with that player key is this player\'s, one with another key is not', async () => {
  const { kept } = await severalPockets(2), { handover } = await leaves({ flag: true, node: true, way: 'stage', kept });
  const owns = /const owns = (\(hex\) => \{.*\});\n/.exec(readFileSync(new URL('../src/pocket-lobby.js', import.meta.url), 'utf8')), entry = /const entryOf = (.*);\n/.exec(readFileSync(new URL('../src/pocket-lobby.js', import.meta.url), 'utf8')); assert.ok(owns && entry);
  const says = (owner, player) => new Function('owner', 'keptPhrases', 'session', 'SEED_KEY', 'POCKET_SEED_FROM', `const entryOf = ${entry[1]}; return ${owns[1]};`)(owner, () => [{ hex: handover.pocketSeed, from: 'pocket', player: owner }, { hex: handover.pocketMore[0], from: 'pocket', player }], { getItem: () => handover.pocketSeed }, 'k', 'pocket')(handover.pocketMore[0]);
  const hello = Buffer.from(pageCurve.pointX(identitySecretFor(Uint8Array.from(Buffer.from(SEED, 'hex'))))).toString('hex');
  assert.equal(says(hello, handover.pocketPlayer), true); assert.equal(says(hello, '00'.repeat(32)), false);
});
test('#8110 the stage shows no hand-over whose further pockets or player are not what they must be', () => {
  const H = 'ab'.repeat(32), good = { pocket: 1, pocketSeed: H, pocketMore: [H], pocketPlayer: H };
  const shows = (o) => { const w = stageWindow('https://arena-verify.github.io/login.html'); return createStage({ win: w.win }).show({ url: 'https://seat1.example/site/verify-sw.html', handover: { ...good, ...o }, node: null }); };
  assert.equal(shows({}), true); assert.equal(shows({ pocketMore: Array(8).fill(H) }), true);
  for (const o of [{ pocketMore: Array(9).fill(H) }, { pocketMore: [] }, { pocketMore: H }, { pocketMore: [H, 'x'] }, { pocketMore: [null] }, { pocketPlayer: 'x' }, { pocketPlayer: undefined }, { seed: H }, { nwc: 'x' }]) assert.equal(shows(o), false, JSON.stringify(Object.keys(o)));
});
test('#8110 a pocket taken back in the lobby is this tab\'s pocket after a reload of the login page; a print it does not keep here, or a word of another page, changes nothing', async () => {
  const { kept, seeds } = await severalPockets(3), at = 'https://seat1.example', r = await leaves({ flag: true, node: true, way: 'stage', kept }), lobby = r.page.frame().contentWindow;
  const own = await stagePocketPrint(seeds[0]), x = await stagePocketPrint(seeds[2]), noted = () => r.page.kept.get(TAB_POCKET), settle = () => new Promise((ok) => setTimeout(ok, 30));
  const say = async (print, from = lobby, origin = at) => { r.page.say(from, origin, { t: 'arena-stage/1', ask: 'pocket', print }); await settle(); return lobby.told.at(-1)?.[0]; };
  assert.equal(noted(), undefined, 'others are handed: not before the frame says so');
  assert.equal((await say(own)).ok, true); assert.equal(noted(), own); lobby.told.length = 0;
  await say(x, {}); await say(x, lobby, 'https://other.example'); assert.equal(noted(), own, 'another source'); assert.equal(lobby.told.length, 0);
  for (const bad of ['', null, 5, x.toUpperCase() + '0', seeds[2]]) assert.deepEqual(await say(bad), { t: 'arena-stage-answer/1', ask: 'pocket', ok: false, why: 'pocket' });
  await say('0'.repeat(16)); assert.equal(noted(), own, 'a print of no pocket kept here');
  // the same pocket kept for another node or another player is in another list: its print is refused
  const list = Object.keys(kept).find((k) => k.startsWith(STAGE_POCKET_KEY)), elsewhere = '6e'.repeat(32); kept[`${list.slice(0, -16)}${'0'.repeat(16)}`] = JSON.stringify([{ hex: elsewhere, at: 1 }]);
  await say(await stagePocketPrint(elsewhere)); assert.equal(noted(), own, 'another node\'s');
  // another wallet signed in meanwhile
  const was = r.ctx.seed; r.ctx.seed = Uint8Array.from(Buffer.from('ef'.repeat(32), 'hex')); await say(x); assert.equal(noted(), own, 'another player signed in'); r.ctx.seed = was;
  assert.equal((await say(x)).ok, true); assert.equal(noted(), x);
  assert.ok(r.page.frame(), 'the lobby stays');
  const again = await leaves({ flag: true, node: true, way: 'stage', kept, tab: new Map(r.page.kept) }); assert.equal(again.handover.pocketSeed, seeds[2]);
});
test('#8110 with others handed the tab\'s print is noted only when the frame says so; a reload before that is handed them again', async () => {
  const { kept, seeds } = await severalPockets(3), at = 'https://seat1.example', stage = { flag: true, node: true, way: 'stage', kept }, own = await stagePocketPrint(seeds[0]);
  const first = await leaves(stage); assert.deepEqual(first.handover.pocketMore, seeds.slice(1)); assert.equal(first.page.kept.get(TAB_POCKET), undefined);
  const r = await leaves({ ...stage, tab: new Map(first.page.kept) }); assert.deepEqual([r.handover.pocketSeed, r.handover.pocketMore], [seeds[0], seeds.slice(1)]);
  r.page.say(r.page.frame().contentWindow, at, { t: 'arena-stage/1', ask: 'pocket', print: own }); await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(r.page.kept.get(TAB_POCKET), own);
  const after = await leaves({ ...stage, tab: new Map(r.page.kept) }); assert.equal(after.handover.pocketSeed, seeds[0]); assert.ok(!('pocketMore' in after.handover));
  // none other: noted at once
  const one = await severalPockets(1), x = await leaves({ ...stage, kept: one.kept }); assert.equal(x.page.kept.get(TAB_POCKET), await stagePocketPrint(one.seeds[0]));
});
test('#8110 the word for a pocket another tab holds notes nothing', async () => {
  const { kept, seeds } = await severalPockets(3), at = 'https://seat1.example', x = await stagePocketPrint(seeds[1]);
  const held = new Set([`arena.stage.pocket.${x}`]), other = { request: async (name, o, fn) => { if (o.ifAvailable && held.has(name)) return fn(null); held.add(name); return fn({ name }); } };
  const r = await leaves({ flag: true, node: true, way: 'stage', kept, tune: (c) => { c.navLocks = () => other; } }), lobby = r.page.frame().contentWindow;
  assert.deepEqual(r.handover.pocketMore, [seeds[2]]);
  r.page.say(lobby, at, { t: 'arena-stage/1', ask: 'pocket', print: x }); await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(r.page.kept.get(TAB_POCKET), undefined);
});
test('#8110 a tab that comes with another tab\'s note and is handed others keeps no note: its reload is handed them again', async () => {
  const { kept, seeds } = await severalPockets(3), own = await stagePocketPrint(seeds[0]), stage = { flag: true, node: true, way: 'stage', kept };
  const held = new Set([`arena.stage.pocket.${own}`]), other = { request: async (name, o, fn) => { if (o.ifAvailable && held.has(name)) return fn(null); held.add(name); return fn({ name }); } };
  const r = await leaves({ ...stage, tab: new Map([[TAB_POCKET, own]]), tune: (c) => { c.navLocks = () => other; } });
  assert.deepEqual([r.handover.pocketSeed, r.handover.pocketMore], [seeds[1], [seeds[2]]]);
  assert.equal(r.page.win.sessionStorage.getItem(TAB_POCKET), null, 'the other tab\'s print is taken away');
  // the first tab is closed and this one reloads before the frame's word
  const again = await leaves({ ...stage, tab: new Map(r.page.kept) });
  assert.deepEqual([again.handover.pocketSeed, again.handover.pocketMore], [seeds[0], seeds.slice(1)]);
});
test('#5414 the login page hands walletSays the way it has: the frame browser stays and frames the node, a wallet of before and every other browser move as before', async () => {
  const place = { origin: 'https://seat1.example', search: '?a=1' }, at = { flag: true, node: true, word: 'new-chrome', chromium: false };
  for (const o of [{ made: Date.now() }, { runs: '1' }, { relay: 'runs' }]) {
    const r = await leaves({ ...at, way: 'stage', place, ...o }); assert.deepEqual([r.framed, r.handover.pocket, 'seed' in r.handover, secrets(r.url), r.noted], [true, 1, false, [], ['1']], JSON.stringify(Object.keys(o)));
  }
  for (const o of [{ way: 'stage', place }, { made: Date.now() }]) { const r = await leaves({ ...at, ...o }); assert.deepEqual([r.framed, r.handover.seed, 'search' in r.handover], [false, SEED, false]); }
});
test('#5414 a second wallet signs in while the hand-over of the first is hashed: no frame is shown for the first one', async () => {
  let hashed = 0, shown = 0;
  await leaves({ flag: true, node: true, way: 'stage', stops: true, tune: (c) => { c.stage = { placeAt: () => '', show: () => { shown += 1; return true; } }; const h = c.sha256; c.sha256 = async (b) => { const r = await h(b); if (new TextDecoder().decode(b).startsWith('%7B')) { hashed += 1; c.seed = Uint8Array.from(Buffer.from('ef'.repeat(32), 'hex')); } return r; }; } });
  assert.deepEqual([hashed, shown], [1, 0]);
});
test('#5414 the login page chooses the way `stage` only by the Safari word, and only where the browser can: no switch word and no address does', () => {
  const way = (safari, word, w) => { let got; vm.runInNewContext(cut('const pocket = installPocket(', '\n  if (/[?&]pocket='), { installPocket: (o) => { got = o.way; }, window: w, pocketFlag: () => true, stageWay: (win) => VP.stageWay(win, safari), POCKET_SWITCH: { testnet4: word }, location: { search: '?pocket=1&stage=1&way=stage' }, store: kv(), auto: true }); return got; };
  for (const word of POCKET_WORDS) assert.deepEqual([way('off', word, winOf()), way('on', word, winOf()), way('paused', word, winOf()), way('on', word, winOf({ brands: ['Chromium'] })), way('paused', word, winOf({ brands: ['Chromium'] })), way('on', word, winOf({ origins: false }))], ['move', 'stage', 'stage', 'move', 'move', 'move'], word);
});
// kanban #8110: the Safari word has a way back. 'paused' keeps the frame for who has a pocket and gives a wallet made now none
test('#8110 stageWay and stageNew: on, paused, off, and any other value', () => {
  const both = (word, w = winOf()) => [VP.stageWay(w, word), VP.stageNew(w, word)];
  assert.deepEqual([both('on'), both('paused'), both('off')], [[true, true], [true, false], [false, false]]);
  for (const word of [true, false, 1, 0, null, '', 'ON', 'On', 'paused ', 'all-paused', 'new-chrome', 'asked', ['on']]) assert.deepEqual(both(word), [false, false], JSON.stringify(word));
  for (const w of [winOf({ brands: ['Chromium'] }), winOf({ origins: false }), winOf({ proto: 'http:' }), winOf({ sw: false }), winOf({ locks: null }), {}]) for (const word of ['on', 'paused', 'off']) assert.deepEqual(both(word, w), [false, false], word);
  assert.deepEqual([VP.stageWay(winOf()), VP.stageNew(winOf())], both(VP.POCKET_STAGE), 'without a word, the file\'s');
});
test('#8110 paused: who has a pocket keeps the frame, a wallet made now takes the way of before', async () => {
  const asked = []; let told = 0;
  const safari = (word) => ({ chromium: false, stage: VP.stageWay(winOf(), word), stageNew: VP.stageNew(winOf(), word) });
  const go = (o) => walletSays({ word: 'new-chrome', ...safari('paused'), says: async (ms) => { asked.push(ms); return o.relay; }, tell: async () => { told += 1; return true; }, ...o });
  for (const note of ['1', 'new']) assert.deepEqual(await go({ note, relay: null }), { on: true, note: '1' }, `it ran on a pocket here: ${note}`);
  assert.equal(asked.length, 0, 'nobody is asked');
  for (const note of [null, 'old']) assert.deepEqual(await go({ note, relay: 'runs' }), { on: true, note: '1' }, `the relay says it runs on one, no stop: ${note}`);
  told = 0;
  assert.deepEqual(await go({ made: true, relay: null }), { on: false, note: null }, 'made now');
  assert.deepEqual(await go({ relay: null }), { on: false, note: null }, 'the relay says nothing');
  assert.deepEqual(await go({ relay: 'none' }), { on: false, note: 'old' });
  assert.deepEqual(await go({ note: 'old', relay: null }), { on: false, note: 'old' });
  assert.equal(told, 0, 'no wallet goes on a pocket and the relay is not written');
  assert.deepEqual(await go({ made: true, ...safari('on') }), { on: true, note: '1' }, "'on': a wallet made now runs on a pocket");
  assert.deepEqual(await go({ relay: 'runs', ...safari('on') }), { on: true, note: '1' }, "'on': no stop");
  // Chrome never reads the word
  for (const word of ['off', 'on', 'paused']) assert.deepEqual(await go({ made: true, chromium: true, stage: VP.stageWay(winOf({ brands: ['Chromium'] }), word), stageNew: VP.stageNew(winOf({ brands: ['Chromium'] }), word) }), { on: true, note: '1' }, `Chrome: ${word}`);
  // the login page itself
  const place = { origin: 'https://seat1.example', search: '?a=1' }, at = { flag: true, node: true, word: 'new-chrome', chromium: false, way: 'stage', place, safari: 'paused' };
  for (const o of [{ runs: '1' }, { runs: 'new' }, { relay: 'runs' }]) {
    const r = await leaves({ ...at, ...o }); assert.deepEqual([r.framed, r.handover.pocket, 'seed' in r.handover, secrets(r.url), r.noted], [true, 1, false, [], ['1']], JSON.stringify(o));
  }
  for (const o of [{ made: Date.now() }, { relay: null }]) { const r = await leaves({ ...at, ...o }); assert.deepEqual([r.framed, r.handover.seed, 'search' in r.handover], [false, SEED, false], JSON.stringify(o)); }
});

test('#8375 the login page really run: the drawn pocket\'s point comes back with it after a quit; one taken back gets none; void at once, also when the read is cut off', async () => {
  const at = 'https://seat1.example', kept = {}, stage = { flag: true, node: true, way: 'stage', kept }, F = 'fe'.repeat(32), settle = () => new Promise((ok) => setTimeout(ok, 30));
  const say = async (r, seed, n) => { r.page.say(r.page.frame().contentWindow, at, { t: 'arena-stage/1', ask: 'born', print: await stagePocketPrint(seed), federation: F, n }); await settle(); };
  const one = await leaves(stage), old = one.handover.pocketSeed; assert.ok(!('pocketAgain' in one.handover));   // its lobby is an old one, or its count came to nothing: it tells none
  const locks = new Set([`arena.stage.pocket.${await stagePocketPrint(old)}`]), held = { request: async (name, o, fn) => fn(o.ifAvailable && locks.has(name) ? null : { name }) };
  const two = await leaves({ ...stage, tune: (c) => { c.navLocks = () => held; } }), own = two.handover.pocketSeed; assert.notEqual(own, old);
  await say(two, old, 5); await say(two, own, 7);   // both entries are seconds old: the older one, taken back in this tab, is refused all the same
  const tabOn = async (seed) => (await leaves({ ...stage, tab: new Map([['arena.login.stage.pocket.tab', await stagePocketPrint(seed)]]) }));
  assert.ok(!('pocketBorn' in (await tabOn(old)).handover)); const three = await tabOn(own); assert.deepEqual([three.handover.pocketSeed, three.handover.pocketAgain, three.handover.pocketBorn], [own, true, { federation: F, n: 7 }]);
  await say(three, own, 0); assert.ok(!('pocketBorn' in (await tabOn(own)).handover));
});

// kanban #8415: a node typed by its address is not on the node list, and the frame finds its hoster only by the page's origin in the list it was handed
import { walletFrameServer as server8415, nodesForWallet as nodes8415, sealWallet as seal8415, openSealedWallet as open8415, WALLET_FRAME_PROTO as PROTO8415 } from '../src/wallet-frame.js';
const k8415 = (c) => c.repeat(64), listed8415 = () => new Map([[k8415('a'), 'https://a.example'], [k8415('b'), 'https://b.example']]);
const session8415 = async (nodes, origin) => {
  const f = server8415({ nodes, parentOrigin: origin, keys: { sessionSecret: () => new Uint8Array(32).fill(7) }, identity: { pubkey: new Uint8Array(32) }, wallet: {}, committeeOf: async () => null, verify: () => false });
  return { hoster: f.hoster, a: await f.handle({ proto: PROTO8415, id: 1, ask: 'pocket.session', args: { round: k8415('1'), index: 0, draw: 0 } }, origin) };
};
test('#8415 a typed node that is not on the list: its frame has a hoster and answers the session ask; the list itself is not changed', async () => {
  const at = listed8415(), typed = { node: k8415('c'), endpoint: 'https://mine.example' };
  const r = await session8415(nodes8415(at, typed), 'https://mine.example');
  assert.equal(r.hoster, k8415('c'));
  assert.equal(r.a.ok, true); assert.equal(r.a.secret, '07'.repeat(32));
  assert.deepEqual([...at], [...listed8415()], 'verifiedAt is only read');
  assert.equal((await session8415(nodes8415(at, null), 'https://mine.example')).hoster, null, 'not chosen: not handed');
});
test('#8415 a typed second name of a listed node: both addresses are handed, each hosts its own page', async () => {
  const nodes = nodes8415(listed8415(), { node: k8415('a'), endpoint: 'https://second.example' });
  for (const o of ['https://a.example', 'https://second.example']) assert.equal((await session8415(nodes, o)).hoster, k8415('a'), o);
  assert.equal(nodes.length, 3);
});
test('#8415 the chosen node at another key of the same origin wins; a listed one chosen is marked in place; no pick is as before', () => {
  const at = listed8415(), plain = [...at].map(([node, endpoint]) => ({ node, endpoint }));
  assert.deepEqual(nodes8415(at, null), plain);
  assert.deepEqual(nodes8415(at, { node: k8415('b'), endpoint: 'https://b.example' }), [plain[0], { ...plain[1], keep: true }]);
  assert.deepEqual(nodes8415(at, { node: k8415('c'), endpoint: 'https://a.example' }).map((n) => n.node), [k8415('c'), k8415('b')]);
});
test('#8415 the chosen node is not dropped from the sealed wallet for its length', async () => {
  const at = new Map(Array.from({ length: 120 }, (_, i) => [i.toString(16).padStart(64, '0'), `https://n${i}.example`]));
  const long = { node: k8415('c'), endpoint: `https://${'x'.repeat(400)}.example` }, key = k8415('2');
  const got = await open8415(key, await seal8415(key, { seed: k8415('3'), nodes: nodes8415(at, long) }));
  assert.ok(got.nodes.length < 121, 'some had to go');
  assert.ok(got.nodes.some((n) => n.endpoint === long.endpoint));
});

// kanban #8415: the same with the list the page itself hands over (its goNodeSite, run as it is), for a node typed by its address
const TYPED8415 = k8415('c'), typedPick8415 = (c) => { c.picked = { endpoint: c.picked.endpoint, node: TYPED8415 }; };
test('#8415 the page hands a typed node that is not on the list to the wallet: its frame has a hoster and answers the session ask', async () => {
  const { handover } = await leaves({ flag: true, node: true, tune: typedPick8415 });
  const r = await session8415(handover.nodes, 'https://seat1.example');
  assert.equal(r.hoster, TYPED8415);
  assert.equal(r.a.ok, true); assert.equal(r.a.secret, '07'.repeat(32));
});
test('#8415 a guard check that fails once and passes at the second try hands the typed node over', async () => {
  const failed = []; let failing = true;
  const { handover } = await leaves({ flag: true, node: true, code: 'goNodeSite().then(() => { healed(); return goNodeSite(); })', tune: (c) => {
    typedPick8415(c);
    const read = c.signedFile; c.signedFile = async (...a) => (failing ? { bytes: null, got: '', signed: { ok: false } } : read(...a));
    c.healed = () => { failing = false; }; c.stateBad = (t) => failed.push(t);
  } });
  assert.equal(failed.length, 1, 'the first try stopped at the safety check');
  assert.match(failed[0], /did not pass the safety check/);
  assert.equal((await session8415(handover.nodes, 'https://seat1.example')).hoster, TYPED8415);
});
