// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5411 (measured on the protocol 42 devnet, merge-42-into-199 4c20cadc3f, Chrome on a test machine, 2026-12-18): with the pocket on by
// default on testnet (#5152), the login page hands over { pocket: 1, walletSealed, ... } and NO seed (#5086, spec 16263 cond. 1). The node's
// registrar (verify-sw.html) still required a seed before anything else and stopped every sign-in at "Stopped: the login page handed nothing
// usable" - its pocket branch (#4895 part 4) was never reached. A pocket hand-over must reach the lobby with a session seed of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(HTML)[1];

function registrar(hash, before = []) {
  const session = new Map(), local = new Map(before), moves = [], replaced = [], posted = [];
  const el = { textContent: '', className: '', style: {}, appendChild: () => {} };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { posted.push(m); setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash }), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {}; win.parent = win;
  const ctx = {
    ...BROWSER, window: win, document: { ...FROM_LOGIN, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => true },
    location: { hash, search: searchOf(hash), pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: (u) => moves.push(u) },
    history: { replaceState: (a, b, u) => moves.push(['replaceState', u]) },
    sessionStorage: { setItem: (k, v) => session.set(k, v), getItem: (k) => session.get(k) ?? null, removeItem: (k) => session.delete(k) },
    localStorage: { setItem: (k, v) => local.set(k, v), getItem: (k) => local.get(k) ?? null, removeItem: (k) => local.delete(k) },
    crypto: globalThis.crypto, Uint8Array, decodeURIComponent, URL, Array, String,
  };
  vm.runInNewContext(SCRIPT, ctx);
  return { session, local, moves, replaced, posted, el };
}
const SELF = 'ab'.repeat(32);
const pocketHandover = '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF,
  pocket: 1, walletSealed: 'sealed-ciphertext', wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html`,
  nodes: [{ node: 'ef'.repeat(32), endpoint: 'https://seat6.testnet.example.org' }], back: `${LOGIN}/login.html?net=testnet` }));

test('#5411 a pocket hand-over (no seed) reaches the lobby with a session seed of its own, not the stop page', async () => {
  const r = registrar(pocketHandover);
  await new Promise((res) => setTimeout(res, 50));
  assert.doesNotMatch(r.el.textContent, /^Stopped/, `the registrar stopped: ${r.el.textContent}`);
  assert.equal(r.posted.length > 0, true, 'the guard was configured');
  assert.match(String(r.session.get('arena.player.seed') || ''), /^[0-9a-f]{64}$/, 'a session seed of its own');
  assert.equal(r.session.get('arena.player.seed.from'), 'pocket');
  assert.equal(r.local.get('arena.seeds'), undefined, 'no phrase list kept');
  assert.deepEqual(r.replaced, ['./']);
});

// ---- WHO SENT THE PLAYER (kanban #6288): since kanban #6937 a hand-over or a log out is taken from the login page only; nobody is asked to confirm another sender ----
const OTHER = 'https://other.example', NODE = 'https://seat6.testnet.example.org', HELD = '11'.repeat(32), GIVEN = '66'.repeat(32);
const store = (o) => { const m = new Map(Object.entries(o)); return { m, setItem: (k, v) => m.set(k, String(v)), getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k) }; };
const signedIn = () => ({ session: store({ 'arena.player.seed': HELD, 'arena.player.seed.from': 'pocket' }),
  local: store({ 'arena.wallet.frame': `${LOGIN}/wallet.html`, 'arena.wallet.login': `${LOGIN}/login.html`, 'arena.login.back': `${LOGIN}/login.html`, 'arena.nwc': 'nostr+walletconnect://kept' }) });
// runs the page's own script and waits for how it ends: the lobby opened, or the way to the login page shown (both are the script's last act)
async function open(hash, { referrer = '', node = NODE, framed = false, search = searchOf(hash) } = {}) {
  const kept = signedIn(), replaced = [], wiped = []; let asked = 0, cleared = 0;
  const el = { textContent: '', className: '', style: {}, kids: [], appendChild(c) { this.kids.push(c); } };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { asked++; setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 52, selfHash: m.selfHash }), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {}; win.parent = framed ? { postMessage: () => {} } : win;
  const at = new URL(node);
  vm.runInNewContext(SCRIPT, { ...BROWSER, window: win, document: { referrer, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => { cleared++; return true; } },
    location: { hash, search, origin: at.origin, hostname: at.hostname, pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: () => {} },
    history: { replaceState: (a, b, u) => wiped.push(u) },
    sessionStorage: kept.session, localStorage: kept.local, decodeURIComponent, Array, String, Promise, console });
  for (let i = 0; i < 500 && !replaced.length && !el.kids.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(replaced.length || el.kids.length, `the page's script did not end: ${el.textContent}`);
  assert.deepEqual(wiped, ['/site/verify-sw.html'], 'the fragment is dropped from the address');
  return { ...kept, el, replaced, asked: () => asked, cleared: () => cleared };
}
const link = (o) => '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF, nodes: [], back: `${OTHER}/login.html`, ...o }));
const pocketOf = (o) => link({ pocket: 1, wallet: `${o}/wallet.html`, login: `${o}/login.html`, back: `${o}/login.html` });
const state = (r) => JSON.stringify([[...r.session.m], [...r.local.m]]);
// nothing kept, started or forgotten, and one way on: the login page
function refused(r, words, why) {
  assert.equal(state(r), state(signedIn()), why);
  assert.deepEqual([r.replaced.length, r.asked(), r.cleared()], [0, 0, 0], `the guard is not touched either (${why})`);
  assert.match(r.el.textContent, words, why);
  assert.equal(r.el.kids.length, 1, why);
  assert.equal(r.el.kids[0].textContent, 'Open the login page', why);
  assert.equal(r.el.kids[0].onclick, undefined, `no way to go on with what was handed over (${why})`);
  assert.match(r.el.kids[0].href, new RegExp(`^${LOGIN.replaceAll('.', '\\.')}/login\\.html\\?(net=testnet&)?at=\\d+$`), why);
}
const SIGN_IN = /Please sign in again on the login page/;

test('#6288/#6937 a hand-over from another page, or one whose sender the browser does not name, keeps, starts and forgets nothing', async () => {
  for (const [hash, referrer] of [[pocketOf(OTHER), `${OTHER}/`], [pocketOf(OTHER), ''], [link({ seed: GIVEN }), `${OTHER}/`], [pocketOf(LOGIN), ''], [pocketOf(LOGIN), `${OTHER}/`]])
    refused(await open(hash, { referrer }), SIGN_IN, `sender "${referrer}"`);
  // the login page's name alone is not enough: the address carries the sha256 of the fragment that page made
  for (const search of ['', searchOf(pocketOf(OTHER))])
    refused(await open(link({ seed: GIVEN }), { referrer: `${LOGIN}/`, search }), SIGN_IN, `?h "${search}"`);
  refused(await open(pocketOf(LOGIN), { referrer: `${LOGIN}/`, framed: true }), SIGN_IN, 'inside somebody\'s frame');
});

test('#6288/#6937 addresses of another origin: no wallet frame of that origin is kept, also when the login page is the sender', async () => {
  const at = (o, page) => `${o}/${page}.html`;
  for (const [wallet, login] of [[OTHER, OTHER], [OTHER, LOGIN], [LOGIN, OTHER]]) {
    const r = await open(link({ pocket: 1, wallet: at(wallet, 'wallet'), login: at(login, 'login'), walletSealed: 'v1.' + 'A'.repeat(64) }), { referrer: `${LOGIN}/` });
    assert.deepEqual(r.replaced, ['./']);
    assert.equal(r.local.getItem('arena.wallet.frame'), at(LOGIN, 'wallet'), 'the frame kept before stands');
    assert.equal(r.local.getItem('arena.wallet.login'), at(LOGIN, 'login'));
    assert.equal(r.local.getItem('arena.wallet.sealed'), null);
    assert.equal(r.local.getItem('arena.login.back'), at(LOGIN, 'login'), 'the way back is not the other origin\'s');
  }
});

test('#6288/#6937 the honest ways in: the login page, and on a node on this device a login page on this device, open the lobby; every other copy is refused', async () => {
  for (const [from, node] of [[LOGIN, NODE], ['http://localhost:8123', 'http://127.0.0.1:9000']]) {
    const r = await open(pocketOf(from), { referrer: `${from}/`, node });
    assert.deepEqual(r.replaced, ['./'], from); assert.equal(r.local.getItem('arena.wallet.frame'), `${from}/wallet.html`);
    assert.equal(r.session.getItem('arena.player.seed'), HELD, 'the tab\'s pocket seed stays');
    assert.equal(r.el.kids.length, 0, 'nothing asked');
  }
  // the node's own origin, a copy on this device seen from a public node, and any other copy
  for (const o of [NODE, 'http://localhost:8123', 'https://my-copy.example'])
    refused(await open(pocketOf(o), { referrer: `${o}/` }), SIGN_IN, o);
});

test('#6288/#6937 a log out: from the login page at once and back to it; from any other page nothing changes', async () => {
  const out = (o) => '#arena-logout=' + encodeURIComponent(`${o}/login.html?logout=1`);
  const honest = await open(out(LOGIN), { referrer: `${LOGIN}/` });
  assert.equal(honest.session.getItem('arena.player.seed'), null); assert.deepEqual(honest.replaced, [`${LOGIN}/login.html?logout=1`]);
  for (const [to, referrer] of [[OTHER, `${OTHER}/`], [LOGIN, `${OTHER}/`], [LOGIN, '']])
    refused(await open(out(to), { referrer }), /Nothing was changed here/, `log out from "${referrer}"`);
});

test('#6937 the login page tells other sites nothing of itself (no-referrer)', () => {
  assert.match(readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8'), /<meta name="referrer" content="no-referrer">/);   // verify.html is built from it
});

test('#6586 the word for a pocket that stakes nothing is kept for this tab, one of two, and goes with the next hand-over', async () => {
  const base = JSON.parse(decodeURIComponent(pocketHandover.slice('#arena-handover='.length)));
  for (const [free, kept] of [['norounds', 'norounds'], ['paused', 'paused'], ['<b>x</b>', undefined], [undefined, undefined]]) {
    const r = registrar('#arena-handover=' + encodeURIComponent(JSON.stringify({ ...base, free }))); await new Promise((res) => setTimeout(res, 50)); assert.equal(r.session.get('arena.pocket.free'), kept); assert.deepEqual(r.replaced, ['./']);
  }
});

test('#8249 a sign-in forgets who was signed in before', async () => {
  const base = JSON.parse(decodeURIComponent(pocketHandover.slice('#arena-handover='.length)));
  const marks = new Set();
  for (const more of [{}, { pocket: 0, seed: '22'.repeat(32) }]) {
    const r = registrar('#arena-handover=' + encodeURIComponent(JSON.stringify({ ...base, ...more })), [['arena.pocket.player', 'aa'.repeat(32)]]);
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(r.replaced, ['./'], 'signed in');
    assert.equal(r.local.has('arena.pocket.player'), false, JSON.stringify(more));
    // and the sign-in has a mark of its own, the same in the browser and in this tab, another one each time
    const mark = r.local.get('arena.pocket.signin'); assert.match(String(mark), /^[0-9a-f]{16}$/, 'no mark of this sign-in'); assert.equal(r.session.get('arena.pocket.signin'), mark);
    assert.equal(marks.has(mark), false, 'two sign-ins with one mark'); marks.add(mark);
  }
});
