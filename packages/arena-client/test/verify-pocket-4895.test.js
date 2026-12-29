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

test('#4895 #5152 the flag: off unless asked for (?pocket=1, that visit alone), never on mainnet (#6937, #7592)', () => {
  const s = kv();
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false, 'testnet: off with nothing asked (owner 2026-12-23: after the bars and the fast games)');
  assert.equal(pocketFlag({ search: '', store: s, testnet: false }), false, 'mainnet: off by default');
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: false }), false, 'never on mainnet, even when asked');
  assert.equal(pocketFlag({ search: '?pocket=0', store: s, testnet: true }), false, 'not with ?pocket=0');
  assert.ok(!s.m.get(POCKET_FLAG_KEY), 'nothing kept');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false, 'nor on the next visit');
  s.set(POCKET_FLAG_KEY, '0'); assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false, 'one kept from before counts no more'); assert.equal(s.m.get(POCKET_FLAG_KEY), '');
  assert.deepEqual(['?net=testnet&pocket=0', '?pocket=0', '', '?net=testnet'].map(withoutPocket), ['?net=testnet', '', '', '?net=testnet']);
  assert.equal(pocketFlag({ search: '?pocket=1', store: s, testnet: true }), true, 'asked for');
  assert.equal(pocketFlag({ search: '', store: s, testnet: true }), false, 'the visit after it: off again');
  const old = kv(); old.set(POCKET_FLAG_KEY, '1');
  assert.equal(pocketFlag({ search: '', store: old, testnet: true }), false, 'an older browser that kept ?pocket=1 is off too');
  const broken = { get: () => { throw new Error('no storage'); }, set: () => { throw new Error('no storage'); } };
  assert.equal(pocketFlag({ search: '', store: broken, testnet: true }), false, 'no storage: off');
  assert.equal(pocketFlag({ search: '?pocket=0', store: broken, testnet: true }), false, 'no storage: off with ?pocket=0');
  assert.equal(pocketFlag({ search: '?pocket=1', store: broken, testnet: true }), true, 'no storage: on when asked for');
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
async function leaves({ flag, node, word = 'on', others = {}, made = 0, relay = 'none', chromium = true, runs = null, tells = true, stops = false, fed = 'fed1invite', held = null, kept = {} }) {
  const base = 'https://seat1.example', sha = (b) => createHash('sha256').update(b).digest('hex'), bytes = new TextEncoder().encode('signed'), moved = [], bad = [], told = [], noted = [];
  const w = fakeWin('https://arena-verify.github.io/login.html?net=testnet');
  const pocket = installPocket({ win: w.win, on: flag, pairing: () => ({ seedHex: SEED, nwc: NWC, nodes: [{ node: '11'.repeat(32), endpoint: base }] }) });
  const file = { sha256: sha(bytes), size: bytes.length }, checkedAt = (at) => ({ ok: true, base: at, bundle: 'b1', files: new Map([['verify-sw.js', file], ['verify-sw.html', file]]), listText: 'list', release: { version: 'v' } });
  const ctx = vm.createContext({ checked: { base, bundle: 'b1', files: new Map([['verify-sw.js', file], ['verify-sw.html', file]]), listText: 'list', release: { version: 'v' } }, picked: { endpoint: base, node: '11'.repeat(32) },
    signedFile: async () => ({ bytes, got: file.sha256, signed: { ok: true, tuple: {} } }), sha256: async (b) => sha(b), EVIDENCE_SLACK: 0, SIGNED_FILES_REQUIRED: true, SERVED_FILE_NOTICE: '', reportServed() {},
    pocketNodeElsewhere, POCKET_SWITCH: { testnet4: word }, censusKeys: new Set(['11'.repeat(32), ...Object.keys(others)]), checkPick: async (x) => (others[x.node] === 'bad' ? { ok: false, why: 'x' } : checkedAt(x.endpoint)), checkOwnDirectory: async () => ({ ok: true }), ownFiles: () => [], localOk: false, listNetwork: 'testnet4',
    pocket, pocketForNode: async ({ base: at }) => ((at === base ? node : others[Object.keys(others).find((k) => at === `https://${k.slice(0, 2)}.example`)] === 'fits') ? { on: true, round: 'ee'.repeat(32), protocol: 42 } : { on: false, why: 'older rounds only' }), handoverWallet, federationForHandover: async () => fed, fedHeld: held, LAST_FEDERATION_KEY, fedsRead: [], store: { get: (k) => (k.startsWith(POCKET_RUNS_KEY) ? runs : kept[k] || null), set(k, v) { if (k.startsWith(POCKET_RUNS_KEY)) noted.push(v); else kept[k] = v; } }, POCKET_PAUSED, pocketSaid: { says: async (s, ms) => { told.push(`asked ${Buffer.from(s).toString('hex') === SEED}${ms ? ` ${ms}` : ''}`); return relay; }, tell: async () => { told.push('told'); return tells; } }, keptFederation, POCKET_RUNS_KEY, walletSays: (o) => walletSays({ ...o, word }), isChromium: () => chromium, pocketAsked: false, newWalletMs: made, inviteFederationId: () => new Uint8Array(32), takesDeposits: () => true, takeNewWallet: () => ({ made: 5 }),
    get: async () => null, getJson: async () => null, fetch: async () => ({ ok: false }), seed: Uint8Array.from(Buffer.from(SEED, 'hex')), nwc: NWC, justCreated: true, verifiedAt: new Map([['11'.repeat(32), base], ...Object.keys(others).map((k) => [k, `https://${k.slice(0, 2)}.example`])]),
    hex: (u) => Buffer.from(u).toString('hex'), crumb() {}, progress() {}, say() {}, $: () => ({}), stateOk() {}, stateBad: (t) => bad.push(t), T() {}, hostName: String, nodeName: String, URL, TextEncoder,
    document: { createElement: () => ({ click() { moved.push(this.href); }, remove() {} }), body: { appendChild() {} } }, location: { origin: 'https://arena-verify.github.io', pathname: '/login.html', search: '?net=testnet', assign: (u) => moved.push(u) } });
  await vm.runInContext(`${cut('const toNode = ', '\n')}\n${cut('const goNodeSite = async ({ skipped = false } = {}) => {', '\n  const signed = ')}\ngoNodeSite();`, ctx);
  if (stops) { assert.equal(moved.length, 0, 'nothing goes to a node'); return { bad, noted, told, moved }; }
  assert.deepEqual(bad, []); assert.equal(moved.length, 1, 'moved once');
  const url = decodeURIComponent(moved[0]), handover = JSON.parse(decodeURIComponent(moved[0].split('#arena-handover=')[1]));
  return { url, handover, told, noted, key: walletKeyOf(w.win.document.cookie) };
}
// a secret in any of the forms it could be written in: hex in either case, base64 (its middle, whatever stands before it), and as numbers
const forms = (hexed) => { const b = Buffer.from(hexed, 'hex'); return [hexed, hexed.toUpperCase(), b.toString('base64').slice(0, 40), b.toString('base64url').slice(0, 40), [...b].join(',')]; };

test('#5086 the login page really run with the pocket on: neither the seed nor the NWC string is anywhere in what goes to the node, only the sealed wallet', async () => {
  const { url, handover, key } = await leaves({ flag: true, node: true });
  for (const f of [...forms(SEED), ...forms(SECRET), 'nostr+walletconnect', key]) assert.ok(!url.includes(f), `the address to the node holds ${f.slice(0, 24)}`);
  assert.equal(handover.pocket, 1); assert.ok(!('seed' in handover) && !('nwc' in handover), Object.keys(handover).join(' '));
  const inside = await openSealedWallet(key, handover.walletSealed);
  assert.deepEqual([inside.seed, inside.nwc, inside.federation], [SEED, NWC, 'fed1invite'], 'sealed under the key that stays in the login page\'s cookie');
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
test('#5414 the switch: one word for the test network alone; paused is the way back, with the wallet at the login page and no seed to a node', async () => {
  assert.deepEqual(Object.keys(POCKET_SWITCH), ['testnet4'], 'mainnet has none'); assert.equal(POCKET_SWITCH.testnet4, 'asked', 'still only when asked for');
  const flag = (word, search = '', testnet = true) => pocketFlag({ search, store: kv(), testnet, word }); for (const w of POCKET_WORDS) assert.equal(flag(w, '?pocket=1', false), false, `never on mainnet: ${w}`);
  assert.deepEqual([flag('asked'), flag('asked', '?pocket=1'), flag('on'), flag('paused'), flag('on', '?pocket=0'), flag('something')], [false, true, true, true, true, false], 'no address takes it back (#7483)');
  const r = await leaves({ flag: true, node: true, word: 'paused', runs: '1' }); assert.deepEqual([r.handover.pocket, r.handover.free, !!r.handover.walletSealed, 'seed' in r.handover, secrets(r.url)], [1, 'paused', true, false, []]);
  assert.deepEqual(handoverWallet({ on: true, seedHex: SEED, free: 'a text of its own' }), { pocket: 1 });
});

test('#5414 new wallets in Chrome first: the switch looks at the wallet and the browser, and a wallet that runs on a pocket goes on with it', async () => {
  const p = (o) => pocketForWallet({ word: 'new-chrome', relay: 'none', ...o }); assert.deepEqual([p({}), p({ made: true }), p({ chromium: true }), p({ made: true, chromium: true }), p({ runs: true }), p({ asked: true })], [false, false, false, true, true, true]);
  for (const word of ['on', 'all-paused']) assert.equal(pocketForWallet({ word, relay: 'none' }), true); assert.equal(pocketForWallet({ word: 'asked', runs: true, made: true, chromium: true }), false);
  assert.deepEqual([isChromium({ userAgentData: { brands: [{ brand: 'Not A' }, { brand: 'Chromium' }] } }), isChromium({ userAgent: 'Chrome/140 Safari' }), isChromium({ userAgentData: { brands: [] } }), isChromium(undefined)], [true, false, false, false]);
  const fresh = await leaves({ flag: true, node: true, word: 'new-chrome', made: Date.now() }); assert.deepEqual([fresh.handover.pocket, 'seed' in fresh.handover], [1, false]);
  const older = await leaves({ flag: true, node: true, word: 'new-chrome', chromium: false }); assert.deepEqual([older.handover.pocket, older.handover.seed], [undefined, SEED], 'as before the pocket');
});
test('#5414 a browser that does not know the wallet asks the relay before the seed goes to a node: it runs on a pocket, and no seed goes; one of before the switch goes on as it was, and is known here from then on', async () => {
  const got = async (o) => { const r = await leaves({ flag: true, node: true, ...o }); return [r.handover.pocket || 0, r.handover.free || '', 'seed' in r.handover, secrets(r.url).length > 0, r.told.join(), r.noted.join()]; };
  for (const [word, free] of [['new-chrome', ''], ['paused', 'paused']]) {
    for (const chromium of [true, false]) for (const runs of [null, 'old']) assert.deepEqual(await got({ word, relay: 'runs', chromium, runs }), [1, free, false, false, word === 'new-chrome' && chromium && !runs ? 'told' : `asked true${runs ? ' 3000' : ''},told`, '1'], `${word} ${chromium} ${runs}`);
    assert.deepEqual(await got({ word, relay: 'none', chromium: word !== 'new-chrome' }), [0, '', true, true, 'asked true', 'old'], `${word}: a wallet of before the switch`);
    assert.deepEqual(await got({ word, relay: null, runs: 'old' }), [0, '', true, true, 'asked true 3000', 'old'], 'the relay silent for once: as it was');
    assert.deepEqual(await got({ word, relay: 'none', runs: '1', tells: false }), [1, free, false, false, 'told', '1'], 'known here: nobody is asked, and nothing waits for the relay');
    assert.deepEqual(await got({ word, relay: null, made: Date.now() }), [1, free, false, false, 'told', '1']); assert.deepEqual((await got({ word, relay: null, made: Date.now(), chromium: false })).slice(0, 3), [0, '', true], 'made just now in another browser');
  }
  for (const [word, free] of [['on', ''], ['all-paused', 'paused']]) assert.deepEqual(await got({ word, relay: 'none', tells: false }), [1, free, false, false, 'told', '1'], word);
});
test('#5414 no answer moves nothing: a wallet not known here stays at the login page, with words and nothing noted; a new one goes only once the relay keeps that it runs on a pocket', async () => {
  for (const word of ['new-chrome', 'paused']) {
    for (const chromium of word === 'new-chrome' ? [false] : [true, false]) { const r = await leaves({ flag: true, node: true, word, relay: null, chromium, stops: true }); assert.deepEqual([r.bad, r.noted, r.told], [['Your wallet cannot be checked right now. Your sats are safe. Try again in a moment.'], [], ['asked true']]); }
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

test('#5414 one relay that says "nothing there" does not move a seed: a browser that can run a pocket takes one, another one asks and goes only on an answer', async () => {
  const asked = [], go = (o) => walletSays({ word: 'new-chrome', says: async () => { asked.push(1); return o.relay; }, tell: async () => false, ...o });
  for (const relay of ['none', null, 'runs']) assert.deepEqual(await go({ chromium: true, relay }), { on: true, note: '1' }, String(relay));
  assert.deepEqual(await go({ chromium: false, relay: 'none' }), { on: false, note: 'old' }); assert.equal((await go({ chromium: false, relay: 'runs' })).on, true);
  assert.match((await go({ chromium: false, relay: null })).stop, /cannot be checked/);
  const { handover, url } = await leaves({ flag: true, node: true, word: 'new-chrome', relay: 'none', chromium: true }); assert.equal(handover.pocket, 1); assert.ok(!('seed' in handover) && !url.includes(SEED));
  asked.length = 0; assert.deepEqual(await go({ word: 'asked', chromium: true, relay: 'none' }), { on: false, note: null }); assert.equal(asked.length, 0, 'with the switch at asked nothing is different');
});
