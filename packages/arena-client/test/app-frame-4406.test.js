// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE REAL APP SPEAKS arena-frame/1 AND RUNS ONLY IN THE LOGIN PAGE'S FRAME (kanban #4406, #3930; ruling 12713 Q3 + Q6; spec §24C.3 (B) 6-8):
// index.html's first script, run in a stand-in window - as a tab of its own, in a frame the page boots, in a frame nobody boots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { pocketFlag, walletSays, POCKET_SWITCH, POCKET_RUNS_KEY } from '../src/verify-pocket.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const FRAME = /<script id="arena-frame">([\s\S]*?)<\/script>/.exec(PAGE);
const P = 'arena-frame/1';
const SEED = 'ab'.repeat(32);
const REST = '<script>window.APP_RAN = 1</script></head><body>the app</body></html>';

function browser({ framed = true, top = false, loading = false } = {}) {
  const timers = [];
  const doc = { written: [], opened: 0, closed: 0, lang: 'en', plaintext: REST, readyState: loading ? 'loading' : 'complete', on: {},
    addEventListener(n, f) { (this.on[n] = this.on[n] || []).push(f); },
    write(s) { this.written.push(s); }, open() { this.opened++; this.written.push('<<open>>'); }, close() { this.closed++; },
    querySelector(q) { return q === 'plaintext' ? { textContent: this.plaintext } : null; },
    head: { innerHTML: '<meta http-equiv="Content-Security-Policy" content="x"><script id="arena-frame">…</script>' },
    documentElement: { getAttribute: (n) => (n === 'lang' ? 'en' : null) } };
  const sent = [], listeners = { message: [], pagehide: [] }, events = [];
  const parent = { postMessage: (m, to) => sent.push({ m: structuredClone(m), to }) };
  const w = { document: doc, navigator: { locks: { request() {} } }, console: { log() {}, warn() {}, error() {} },
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].f = null; },
    addEventListener: (n, f) => (listeners[n] = listeners[n] || []).push(f), dispatchEvent: (e) => events.push(e),
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    Object, JSON, Map, Set, Array, String, Number, Math };
  w.window = w;
  if (top) { w.top = w; w.parent = w; } else if (framed) { w.top = {}; w.parent = parent; }
  const ctx = vm.createContext(w);
  const run = () => vm.runInContext(FRAME[1], ctx);
  const from = (m, source = parent) => { for (const f of [...listeners.message]) f({ source, data: { proto: P, ...m } }); };
  const tick = () => { const t = timers.splice(0); for (const x of t) if (x.f) x.f(); };
  return { w, doc, sent, run, from, tick, listeners, events };
}

test('opened as a tab of its own: nothing but "Open your login page", no app script parsed, nothing sent', () => {
  const b = browser({ top: true });
  b.run();
  assert.equal(b.doc.written.length, 1);
  assert.match(b.doc.written[0], /<h1>Open your login page<\/h1>/);
  assert.match(b.doc.written[0], /<plaintext hidden>$/, 'the rest of the page is not held unparsed');
  assert.doesNotMatch(b.doc.written[0], /<input|name|PIN|words/i, 'the notice has a field or names a secret');
  assert.equal(b.sent.length, 0);
});

test('not a browser\'s window (a test\'s): the script does nothing', () => {
  const b = browser({ framed: false });
  b.run();
  assert.deepEqual(b.doc.written, []);
  assert.equal(b.w.ARENA_FRAME, undefined);
});

test('in the login page\'s frame: ready -> boot -> the stored keys -> the app parsed with the seed in memory, the page\'s store as localStorage', () => {
  const b = browser();
  b.run();
  assert.deepEqual(b.doc.written, ['<plaintext hidden>'], 'the app is not held until the boot');
  assert.deepEqual(b.sent.map((x) => x.m), [{ t: 'ready', port: 1, proto: P }]);
  assert.equal(typeof b.w.navigator.locks, 'undefined', 'the opaque origin\'s locks are still offered to the app');
  // a boot from anyone but the parent, or one without a seed, is not taken
  b.from({ t: 'boot', config: {}, wallet: { seed: SEED } }, {});
  b.from({ t: 'boot', config: {}, wallet: { seed: 'no seed' } });
  assert.equal(b.sent.length, 1);
  b.from({ t: 'boot', config: { frontend_pk: '02' + 'cd'.repeat(32), node: 'ef'.repeat(32) }, wallet: { seed: SEED.toUpperCase() } });
  assert.deepEqual(b.sent[1].m, { t: 'store-get', key: 'arena-frame.index', id: 'arena-frame:index', proto: P });
  // the index: two keys of the app, and a seed key an older frame might have named - never asked for
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: JSON.stringify({ next: 4, slots: { 'arena.wallet.a': 's1', 'arena.history': 's2', 'arena.seeds': 's3' } }) });
  const asked = b.sent.slice(2).map((x) => x.m);
  assert.deepEqual(asked.map((m) => m.key).sort(), ['s1', 's2']);
  assert.equal(b.doc.opened, 0, 'the app ran before its keys were in');
  b.from({ t: 'store-value', key: 's1', id: 'arena-frame:arena.wallet.a', value: 'notes' });
  b.from({ t: 'store-value', key: 's1', id: 'arena-frame:arena.wallet.a', value: 'notes' });   // a second answer counts once
  assert.equal(b.doc.opened, 0);
  b.from({ t: 'store-value', key: 's2', id: 'arena-frame:arena.history', value: 'round 1 won' });
  assert.equal(b.doc.opened, 1);
  const html = b.doc.written.at(-1);
  assert.ok(html.startsWith('<!DOCTYPE html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="x"><script id="arena-frame">'), html.slice(0, 120));
  assert.ok(html.endsWith(REST), 'the held rest of the page is not parsed again as it was');
  assert.equal(b.doc.closed, 1);
  // what the app finds
  assert.equal(b.w.sessionStorage.getItem('arena.player.seed'), SEED);
  assert.equal(b.w.localStorage.getItem('arena.wallet.a'), 'notes');
  assert.equal(b.w.localStorage.getItem('arena.history'), 'round 1 won');
  assert.equal(b.w.ARENA_FRAME.config.frontend_pk, '02' + 'cd'.repeat(32));
  assert.ok(Object.isFrozen(b.w.ARENA_FRAME));
  // the second parse runs the frame script again: it does nothing
  const n = b.doc.written.length; b.run(); assert.equal(b.doc.written.length, n);
  // the app writes: the seed and the kept phrases never reach the page's store; the rest does, once, after a short wait
  const before = b.sent.length;
  b.w.localStorage.setItem('arena.seeds', JSON.stringify([{ hex: SEED }]));
  b.w.localStorage.setItem('arena.player.seed', SEED);
  b.w.localStorage.setItem('arena.seed.held.' + SEED.slice(0, 16), '{}');
  b.w.localStorage.setItem('arena.seeds.broken.123', JSON.stringify([{ hex: SEED }]));   // kanban #8262: a copy of the list holds the same keys
  b.w.sessionStorage.setItem('arena.player.seed', SEED);
  b.w.localStorage.setItem('arena.history', 'round 2 won');
  b.w.localStorage.setItem('arena.new', 'x');
  b.w.localStorage.removeItem('arena.wallet.a');
  assert.equal(b.sent.length, before, 'a write went out before the wait');
  b.tick();
  const out = b.sent.slice(before).map((x) => x.m);
  assert.equal(JSON.stringify(out).includes(SEED), false, 'the seed went to the page\'s store');
  assert.deepEqual(out.filter((m) => m.t === 'store-put' && m.key !== 'arena-frame.index').map((m) => [m.key, m.value]), [['s2', 'round 2 won'], ['s4', 'x']]);
  assert.deepEqual(out.filter((m) => m.t === 'store-del').map((m) => m.key), ['s1']);
  const ix = JSON.parse(out.find((m) => m.key === 'arena-frame.index').value);
  assert.deepEqual(ix, { next: 5, slots: { 'arena.history': 's2', 'arena.seeds': 's3', 'arena.new': 's4' } });
  // open-round: what is waiting goes first, then the round; a refusal is told to the app
  b.w.localStorage.setItem('arena.handoff.rec', 'r');
  const h = { v: 1, round: '11'.repeat(32) };
  const k = b.sent.length;
  b.w.ARENA_FRAME.openRound('https://node.example', h);
  assert.deepEqual(b.sent.slice(k).map((x) => x.m.t), ['store-put', 'store-put', 'open-round']);
  assert.deepEqual(b.sent.at(-1).m, { t: 'open-round', hoster: 'https://node.example', handoff: h, proto: P });
  b.from({ t: 'open-round-refused', why: 'expired' });
  assert.equal(b.events.at(-1).type, 'arena-open-round-refused');
  b.w.ARENA_FRAME.signOut();
  assert.equal(b.sent.at(-1).m.t, 'sign-out');
});

test('a frame with nothing stored yet starts at once after the boot', () => {
  const b = browser();
  b.run();
  b.from({ t: 'boot', config: {}, wallet: { seed: SEED } });
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(b.doc.opened, 1);
  assert.equal(b.w.localStorage.length, 0);
});

test('a frame nobody boots (another site\'s) asks 40 times, then shows what a tab of its own shows', () => {
  const b = browser();
  b.run();
  for (let i = 0; i < 45; i++) b.tick();
  assert.equal(b.sent.filter((x) => x.m.t === 'ready').length, 40);
  assert.equal(b.doc.opened, 1);
  assert.match(b.doc.written.at(-1), /<h1>Open your login page<\/h1>/);
  assert.equal(b.w.ARENA_FRAME, undefined);
});

test('in the frame the app cannot move the tab, type the words or keep a deleted account: the page does those', () => {
  const hand = PAGE.slice(PAGE.indexOf('window.ARENA_HANDOFF = async'), PAGE.indexOf('// BACK WITHOUT ?returned'));
  assert.equal(/location\.assign\(/.test(hand), false, 'the hosted round is still opened by location.assign');
  assert.equal((hand.match(/goHosted\(url, pick\.hoster\.origin, h\)/g) || []).length, 3);   // the third: OPR's tile join, kanban #5121b (9e1fca7157)
  // in the frame the page opens the round; outside it the lobby's own play frame (kanban #5121/#5128, a815becdb0) or, where the game does not speak it, the tab
  assert.match(PAGE, /const goHosted = \(url, hoster, h\) => \{ const leave = [^\n]*\n(?:\s*\/\/[^\n]*\n)*\s+const go = [^\n]*return location\.assign\(url\);[^\n]*a\.rel = 'noreferrer';[^\n]*\n\s+if \(window\.ARENA_FRAME\) leave\(\(\) => window\.ARENA_FRAME\.openRound\(hoster, h\)\);\s+else if \(C\.frameSpeaks\(\{[^}]*\}\)\) playFrame\(url, hoster, h\); else leave\(go\); \};/);
  const restore = PAGE.slice(PAGE.indexOf('window.ARENA_RESTORE_SEED = (text) => {'), PAGE.indexOf('const got = ARENACLIENT.restoreSeed('));
  assert.match(restore, /if \(window\.ARENA_FRAME\) return \{ ok: false,/);
  assert.match(PAGE, /onDeleted: \(\) => \(window\.ARENA_FRAME \? window\.ARENA_FRAME\.signOut\(\) : location\.reload\(\)\)/);
});

// kanban #4501 (RULED comment 13888): the confirmation window's round comes in the boot, and its requests and answers go through the login page
test('#4501 boot.confirm names the confirmation\'s round; confirm-in from the parent reaches the app, its answers go out as confirm-out', () => {
  const b = browser();
  b.run();
  const R = 'ab'.repeat(32);
  b.from({ t: 'boot', config: {}, wallet: { seed: SEED }, confirm: R });
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(b.w.ARENA_FRAME.confirm, R);
  const seen = [];
  const before = b.events.length;
  b.from({ t: 'confirm-in', origin: 'https://node.example', data: { type: 'arena-confirm-request', id: 'x1' } });
  b.from({ t: 'confirm-in', origin: 'https://evil.example', data: { type: 'arena-confirm-request' } }, {});   // not from the parent: dropped
  for (const e of b.events.slice(before)) seen.push(JSON.parse(JSON.stringify([e.type, e.detail])));
  assert.deepEqual(seen, [['arena-confirm-in', { origin: 'https://node.example', data: { type: 'arena-confirm-request', id: 'x1' } }]]);
  const n = b.sent.length;
  b.w.ARENA_FRAME.confirmOpener.postMessage({ type: 'arena-confirm-answer', id: 'x1', ok: true }, 'https://node.example');
  assert.deepEqual(b.sent.slice(n).map((x) => x.m), [{ t: 'confirm-out', origin: 'https://node.example', data: { type: 'arena-confirm-answer', id: 'x1', ok: true }, proto: P }]);
  // a boot without one, or with no round id: no confirmation
  const c = browser(); c.run();
  c.from({ t: 'boot', config: {}, wallet: { seed: SEED }, confirm: 'not a round' });
  c.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(c.w.ARENA_FRAME.confirm, null);
});

// kanban #4506 (4), rc3 smoke #3896 comment 13915: the way back - the login page opened as ?returned=<round>&via=<keys> boots its frame with them;
// the frame keeps them (ARENA_FRAME.returned / .via) and the app shows the result card from them instead of moving on to the closed round
test('#4506 boot.returned and boot.via name the round the player came back from; anything else is none', () => {
  const b = browser();
  b.run();
  const R = 'cd'.repeat(32), K = 'ef'.repeat(32);
  b.from({ t: 'boot', config: {}, wallet: { seed: SEED }, returned: R, via: [K, 'not a key', K.toUpperCase()] });
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(b.w.ARENA_FRAME.returned, R);
  assert.deepEqual([...b.w.ARENA_FRAME.via], [K]);
  const c = browser(); c.run();
  c.from({ t: 'boot', config: {}, wallet: { seed: SEED }, returned: 'not a round', via: 'x' });
  c.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(c.w.ARENA_FRAME.returned, null);
  assert.deepEqual([...c.w.ARENA_FRAME.via], []);
  // the app reads it where it reads ?returned, and its result card names the hosters the frame was told of
  assert.match(PAGE, /const rid = C\.handoffReturned\(location\.search\) \|\| \(window\.ARENA_FRAME && window\.ARENA_FRAME\.returned\) \|\| null;/);
  assert.match(PAGE, /C\.handoffReturnedVia\(returnedSearch\(\), /);
});

// kanban #4507 (#4504 live smoke): over a real network the boot came before the first parse reached the end of index.html - the rewrite took
// the ~180 kB parsed so far into <plaintext> and the app frame stayed blank. The rewrite waits for the end of the first parse.
test('#4507 a boot answered while the document is still loading rewrites it only after the first document loaded, with the whole rest', () => {
  const b = browser({ loading: true });
  b.doc.plaintext = REST.slice(0, 20);   // what the parser has reached so far
  b.run();
  b.from({ t: 'boot', config: {}, wallet: { seed: SEED } });
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(b.doc.opened, 0, 'the document was rewritten before its first parse ended (a truncated app)');
  for (let i = 0; i < 45; i++) b.tick();   // a slow end of the parse: the frame does not give up on a boot it has
  assert.equal(b.doc.opened, 0, 'the frame showed the notice while it waited for the end of the parse');
  b.doc.plaintext = REST; b.doc.readyState = 'interactive';
  for (const f of b.doc.on.DOMContentLoaded || []) f();
  assert.equal(b.doc.opened, 0, 'the document was rewritten before the first one loaded (its first blocking script is lost)');
  b.doc.readyState = 'complete';
  for (const f of b.listeners.load || []) f();
  assert.equal(b.doc.opened, 1);
  assert.ok(b.doc.written.at(-1).endsWith(REST), 'the rewrite did not take the whole rest of the page');
  assert.equal(b.w.ARENA_FRAME.proto, P);
});

// kanban #5414: the framed lobby (no service worker, or redirect=0). The word new-chrome makes pocket.on true at every visit of this network, so the frame's boot has to carry the seed of a wallet that runs on no pocket
const LOGIN = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

for (const word of ['asked', POCKET_SWITCH.testnet4]) test(`the framed lobby opens for a new player under ${word}`, async () => {
  const at = LOGIN.indexOf('const fromFrame = async (m, l) => {'), end = LOGIN.indexOf("else if (m.t === 'store-get')", at);
  const seed = Buffer.from(SEED, 'hex'), boots = [], link = { wallet: seed, send() {}, boot: (m) => boots.push(m) };   // the wallet runApp made this frame for
  const pocket = { on: pocketFlag({ search: '?net=testnet&redirect=0', store: { get: () => null, set() {} }, testnet: true, word }) };
  const c = vm.createContext({ link, frame: {}, seed, hex: (u) => Buffer.from(u).toString('hex'), picked: { endpoint: 'https://a.example' }, checked: null, pocket, pocketForNode: async () => ({ on: true }), getJson() {}, get() {}, confirmRound: null, window: {}, back: null });
  await vm.runInContext(`${LOGIN.slice(at, end)}\n};\nfromFrame({ t: 'ready' }, link)`, c);
  assert.equal(boots.length, 1);
  const b = browser(); b.run(); b.from(JSON.parse(JSON.stringify(boots[0])));
  b.from({ t: 'store-value', key: 'arena-frame.index', id: 'arena-frame:index', value: null });
  assert.equal(b.doc.opened, 1, `boot.wallet = ${Object.keys(boots[0].wallet)}: the app never starts`);
});

// the login page's own code from runApp to the frame's messages, with stand-ins for the rest of the page; strict as the module is, so a name runApp does not have is an error here too.
// A browser that says it is Chrome (a framed lobby runs no pocket in that one either), a wallet this browser notes `note` of (nothing by default), and a relay that answers `relay`
const B = 'ef'.repeat(32);
async function framedLobby(relay, note = null, asked = false, o = {}) {
  const code = LOGIN.slice(LOGIN.indexOf('const runApp = async () => {'), LOGIN.indexOf("const returned = new URLSearchParams(location.search).get('returned');"));
  const madeNow = LOGIN.slice(LOGIN.indexOf('const madeNow = '), LOGIN.indexOf('\n', LOGIN.indexOf('const madeNow = ')));   // whose mark of a create it is
  const seen = { asked: 0, tells: 0, frames: 0, boots: [], told: [], noted: [] };
  const link = { send() {}, boot: (m) => seen.boots.push(JSON.parse(JSON.stringify(m))), close() {}, fromWindow() {} };
  const node = { className: '', value: '', replaceChildren() {} };
  let onMessage = null;
  const c = vm.createContext({ URL, TextEncoder, AbortController, location: new URL(`https://login.example/verify.html?net=testnet&redirect=0${asked ? '&pocket=1' : ''}`), window: {}, addEventListener() {},
    show() {}, crumb() {}, say() {}, $: () => node, el: () => { seen.frames++; return { contentWindow: {} }; }, frame: null, link: null, frameLink: (win, o) => { onMessage = o.onMessage; return link; },
    fullCheck: null, checked: { files: new Map(), verified: 1, base: 'https://a.example' }, picked: { endpoint: 'https://a.example' }, checkOwnDirectory: async () => { if (o.during && !o.done) { o.done = true; c.seed = Buffer.from(B, 'hex'); await vm.runInContext('runApp()', c); } return { ok: true, checked: 1 }; },
    waiting: null, held: null, holdWallet: async () => ({ ok: true, release() {} }), fstore: null, frameStore: async () => ({}), confirmRound: null, confirmRelayIn: () => null, askers: null, back: null,
    seed: Buffer.from(SEED, 'hex'), hex: (u) => Buffer.from(u).toString('hex'), sha256: async (u) => createHash('sha256').update(u).digest('hex'),
    pocket: { on: true }, pocketForNode: async () => ({ on: true }), getJson() {}, get() {}, isChromium: () => true,
    walletSays: (o) => walletSays({ ...o, word: 'new-chrome' }), POCKET_RUNS_KEY, newWalletMs: o.otherMade ? Date.now() : 0, seedMade: o.otherMade ? Buffer.from(B, 'hex') : null, pocketAsked: asked, pocketSaid: { says: async (s) => { seen.asked++; return Buffer.from(s).toString('hex') === B ? 'runs' : relay; }, tell: async () => { seen.tells++; return true; } },
    store: { get: (k) => (k === RUNS_KEY ? note : null), set: (k, v) => seen.noted.push([k, v]), del() {} }, progress() {}, stateBad: (t) => seen.told.push(t) });
  await vm.runInContext(`'use strict';\n${madeNow}\n${code}\nglobalThis.runApp = runApp; runApp()`, c);
  if (o.before) { c.seed = Buffer.from(B, 'hex'); await vm.runInContext('runApp()', c); }
  if (onMessage) await onMessage({ t: 'ready' });
  return seen;
}
const RUNS_KEY = POCKET_RUNS_KEY + createHash('sha256').update(Buffer.from(SEED, 'hex')).digest('hex').slice(0, 16);

test('framed, a wallet the relay says runs on a pocket: stopped with the words, no frame booted, no seed sent', async () => {
  const seen = await framedLobby('runs');
  assert.deepEqual(seen.told, ['This wallet lives in the browser where you made it (Chrome, Edge or Brave on a computer or Android). Open it there to play for sats.']);
  assert.equal(seen.frames, 0, 'a frame was made');
  assert.deepEqual(seen.boots, [], 'something was booted');
  assert.equal(seen.asked, 1);
  assert.deepEqual(seen.noted, []);
});

test('framed, a wallet the relay says never ran on one: booted with its seed, relay asked once', async () => {
  const seen = await framedLobby('none');
  assert.deepEqual(seen.boots.map((m) => m.wallet), [{ seed: SEED }]);
  assert.equal(seen.asked, 1);
  assert.deepEqual(seen.noted, [[RUNS_KEY, 'old']]);
  assert.deepEqual(seen.told, []);
});

test('framed, a wallet this browser notes as running on a pocket (note \'1\'): stopped with the new sentence, no frame booted, no seed sent', async () => {
  const seen = await framedLobby('none', '1');
  assert.deepEqual(seen.told, ['This wallet lives in this browser, but this window cannot open it. Open your login page in a normal browser window.']);
  assert.equal(seen.frames, 0, 'a frame was made');
  assert.deepEqual(seen.boots, [], 'something was booted');
  assert.equal(seen.asked, 0);
  assert.deepEqual(seen.noted, [[RUNS_KEY, '1']]);
});

test('framed with ?pocket=1, a wallet the relay says never ran on a pocket: booted with its seed, nothing told to the relay', async () => {
  const seen = await framedLobby('none', null, true);
  assert.deepEqual(seen.boots.map((m) => m.wallet), [{ seed: SEED }]);
  assert.deepEqual([seen.asked, seen.tells, seen.noted, seen.told], [1, 0, [[RUNS_KEY, 'old']], []]);
});

test('C4-3 the framed lobby: an old wallet is not made now by another wallet\'s create', async () => {
  const seen = await framedLobby('none', null, false, { otherMade: true });
  assert.deepEqual([seen.asked, seen.tells, seen.noted, seen.told], [1, 0, [[RUNS_KEY, 'old']], []]);
  assert.deepEqual(seen.boots.map((m) => m.wallet), [{ seed: SEED }]);
});

// a second sign-in while the first one's run is still going: its seed is not booted on the first one's answer
for (const k of ['during', 'before']) test(`#5414 framed: B (relay says runs) signs in ${k === 'during' ? "while A's own files are checked" : "before A's frame says ready"}: B's seed is not booted`, async () => {
  const s = await framedLobby('none', null, false, { [k]: true });
  assert.ok(!s.boots.some((m) => m.wallet.seed === B), 'the seed of a wallet that runs on a pocket was booted');
});

// kanban #5414: under the node's guard the lobby also runs as the page in the login page's frame - the direct parent a login origin and the top
const NODE = 'https://node.example', LOGIN_AT = 'https://arena-verify.github.io';
function underGuard({ parent = LOGIN_AT, parentIsTop = true, guard = true, ancestors = true, host = NODE, search = '', topIs = null } = {}) {
  const b = browser();
  const replaced = [];
  b.w.URL = URL;
  if (guard) b.w.navigator.serviceWorker = { controller: { scriptURL: `${host}/site/verify-sw.js` } };
  b.w.location = { origin: host, hostname: new URL(host).hostname, pathname: '/site/', search, href: `${host}/site/${search}`, ...(ancestors ? { ancestorOrigins: parentIsTop ? [parent] : [parent, LOGIN_AT] } : {}) };
  b.doc.referrer = `${parent}/`;
  // a parent of another origin lets nobody read its location
  const theirs = () => Object.defineProperty(b.w.parent, 'location', { configurable: true, get() { throw new Error('cross-origin'); } });
  if (parent === host) b.w.parent.location = { origin: host, replace: (u) => replaced.push(u) }; else theirs();
  b.w.top = topIs || (parentIsTop ? b.w.parent : { get location() { throw new Error('cross-origin'); } });
  b.run();
  return { ...b, replaced, ran: b.doc.written.length === 0 && b.w.ARENA_FRAME === undefined };
}

test('#5414 framed by the login page under the guard: it runs as the page does - nothing held, nothing asked: only the word that no game runs (kanban #8110)', () => {
  for (const ancestors of [true, false]) {
    const b = underGuard({ ancestors });
    assert.equal(b.ran, true, `ancestorOrigins ${ancestors}`);
    assert.deepEqual(b.sent.map((x) => [x.m.ask, x.m.on, x.m.framed]), [['play', false, false]]);
  }
});

test('#5414 every other frame is as before: held until a boot', () => {
  for (const [why, how] of [['another origin', { parent: 'https://evil.example' }], ['another origin, by the referrer', { parent: 'https://evil.example', ancestors: false }],
    ['a name that only starts like it', { parent: `${LOGIN_AT}.evil.example` }], ['no guard', { guard: false }], ['the login page as parent but not the top', { parentIsTop: false }],
    ['a sandboxed parent', { parent: 'null' }], ['a page of this device on a public node', { parent: 'https://localhost:8443' }]]) {
    const b = underGuard(how);
    assert.equal(b.ran, false, why);
    assert.deepEqual(b.doc.written, ['<plaintext hidden>'], why);
    assert.equal(b.sent.length, 1, why);
  }
});

test('#5414 the login addresses are one list: the start script\'s, which the rest of the page uses', () => {
  assert.match(FRAME[1], /window\.ARENA_OUR_LOGIN = function/);
  assert.equal(PAGE.split('window.ARENA_OUR_LOGIN = function').length, 2);
});

// kanban #5414, an old client's way back (#5121): framed by the lobby of its own origin, the address goes to that lobby - its parent, whatever the top is
test('#5414 the way back of an old client goes to the lobby that frames it, also when the lobby is itself framed', () => {
  const search = `?returned=${'ab'.repeat(32)}`;
  for (const parentIsTop of [true, false]) {
    // (a devnet's lobby is an address of this device, so "a login page" too: its own origin still comes first)
    for (const host of [NODE, 'https://localhost:8443']) {
      const b = underGuard({ parent: host, host, parentIsTop, search });
      assert.deepEqual(b.replaced, [`${host}/site/${search}`], `top ${parentIsTop} ${host}`);
      assert.deepEqual(b.doc.written, ['<plaintext hidden>']);
      assert.equal(b.sent.length, 0);
    }
  }
  // framed by the login page itself with ?returned=: the lobby, not a client's frame
  const b = underGuard({ search });
  assert.equal(b.ran, true);
  assert.deepEqual(b.replaced, []);
});

// kanban #8110: with the lobby as the page on top and a frame between, the address goes to the top, as the page of 1 January sends it
test('#8110 the way back of an old client: the top when it is of this origin, the parent only when the top is not, nobody when both are foreign', () => {
  const search = `?returned=${'ab'.repeat(32)}`, there = [`${NODE}/site/${search}`];
  const toTop = [], top = { location: { origin: NODE, replace: (u) => toTop.push(u) } };
  const a = underGuard({ parent: NODE, host: NODE, parentIsTop: false, search, topIs: top });
  assert.deepEqual([toTop, a.replaced], [there, []], 'the top of this origin, a frame between: the top, not the frame between');
  assert.deepEqual(a.doc.written, ['<plaintext hidden>']);
  // a top of another origin - unreadable, or readable and different (the login page's frame): the parent of this origin
  const other = { location: { origin: LOGIN_AT, replace: () => assert.fail('a foreign top is never replaced') } };
  for (const topIs of [null, other]) {
    const b = underGuard({ parent: NODE, host: NODE, parentIsTop: false, search, topIs });
    assert.deepEqual(b.replaced, there);
    assert.deepEqual(b.doc.written, ['<plaintext hidden>']);
  }
  const c = underGuard({ parent: 'https://evil.example', parentIsTop: false, search });
  assert.deepEqual(c.replaced, []);
  assert.equal(c.ran, false, 'held as every other frame');
  assert.equal(c.sent.length, 1);
});

// kanban #5414: every way from the lobby to the sign-in. In the login page's frame the lobby asks that page (verify-stage.js) and never moves its own window;
// as the top page each way goes where it always went. The page's own script text, run after its own start script
const part = (from, to) => { const a = PAGE.indexOf(from), z = PAGE.indexOf(to, a + from.length); assert.ok(a > 0 && z > a, `the page holds ${from}`); return PAGE.slice(a, z); };
const PARTS = [
  part('  window.ARENA_LOG_OUT = () => {', "  { let back = ''; try { back = window.ARENA_BROWSER_STORE()"),
  part('    window.ARENA_LOGIN_PAGE_URL = () => {', "    try {\n      if (navigator.serviceWorker && /^\\/site\\//"),
  'window.TEST = { leaveWhenFree, guardRefused, sayNewVersion };',
  `window.TEST.codeMissing = () => { ${part("const open = document.createElement('a'); open.id = 'arena-open-login';", '        return;\n')} };`,
  part('    function depositPlace() {', '    function depositWait('),
  part('    window.ARENA_SHOW_NOTICE = (', '    // A DEPOSIT WINDOW STILL OPEN'),
  `window.TEST.testSats = () => { ${part("const notice = (text, link) => {", '        b.addEventListener(')} const hasWallet = () => false; ${part("if (!hasWallet()) { notice('Sign in first", '          if (asking && dep')} };`,
];
const BACK = `${LOGIN_AT}/login.html?net=testnet&node=x`;
function lobby({ frame = LOGIN_AT, back = BACK, sw = { controller: { scriptURL: `${NODE}/site/verify-sw.js` } }, navigation = undefined } = {}) {   // frame null: the lobby is the top page
  const b = browser({ top: frame === null }), w = b.w, log = [], byId = (id) => body.all().find((e) => e.id === id) || null;
  class El {
    constructor(tag) { this.tag = tag; this.kids = []; this.style = {}; this.attrs = {}; this.up = null; }
    get parentElement() { return this.up; }
    appendChild(c) { c.remove(); c.up = this; this.kids.push(c); return c; }
    append(...cs) { for (const c of cs) if (c instanceof El) this.appendChild(c); }
    before(c) { this.up.appendChild(c); }
    remove() { if (this.up) this.up.kids = this.up.kids.filter((x) => x !== this); this.up = null; }
    setAttribute(k, v) { this.attrs[k] = v; }
    all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
    // a tap: the handler, then where the link goes on its own
    tap() { let stopped = false; if (this.onclick) this.onclick({ preventDefault() { stopped = true; } }); if (this.tag === 'a' && !stopped) log.push([this.target === '_top' ? 'top' : 'own', this.href]); }
  }
  const body = new El('body'), err = body.appendChild(new El('div')), dep = body.appendChild(new El('div')); dep.id = 'arena-deposit';
  const keep = (o) => { const m = new Map(Object.entries(o)); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const store = keep({ 'arena.seeds': JSON.stringify([{ hex: SEED, from: 'imported' }]), 'arena.nwc': 'x', 'arena.nostr': 'x', ...(back ? { 'arena.login.back': back } : {}) }), session = keep({ 'arena.player.seed': SEED });
  Object.assign(b.doc, { body, createElement: (t) => new El(t), createTextNode: (t) => t, getElementById: byId });
  w.navigator.serviceWorker = sw; w.navigation = navigation;
  w.location = { origin: NODE, hostname: 'node.example', pathname: '/site/', search: '', href: `${NODE}/site/`, assign: (u) => log.push(['assign', u]), replace: (u) => log.push(['replace', u]), reload: () => log.push(['reload']), ...(frame ? { ancestorOrigins: [frame] } : {}) };
  if (frame) {
    w.parent.postMessage = (m, to) => log.push(['ask', structuredClone(m), to, session.getItem('arena.player.seed'), store.getItem('arena.nwc')]);
    Object.defineProperty(w.parent, 'location', { get() { throw new Error('cross-origin'); } }); w.top = w.parent;
  }
  const every = [];
  Object.assign(w, { URL, Date, RegExp, err, localStorage: store, sessionStorage: session, ARENA_BROWSER_STORE: () => store, ARENA_QUIET: () => true, setInterval: (f) => every.push(f), clearInterval: (i) => { every[i - 1] = null; },
    removeEventListener: (n, f) => { b.listeners[n] = (b.listeners[n] || []).filter((x) => x !== f); } });
  b.run();
  const start = log.splice(0);
  for (const p of PARTS) vm.runInContext(p, w);
  return { w, log, start, session, store, body, tick: b.tick, beat: () => { for (const f of [...every]) if (f) f(); }, link: () => byId('arena-to-login')?.kids.find((k) => k.tag === 'a') || null, find: (f) => body.all().find(f),
    say: (data, { source = w.parent, origin = LOGIN_AT } = {}) => { for (const f of [...b.listeners.message]) f({ source, origin, data }); } };
}
const signIn = (l) => { l.w.TEST.sayNewVersion(); l.find((e) => e.tag === 'button' && e.textContent === 'Sign in').tap(); };
const WAYS = [   // the way, what the player or the page does, the word it asks with, where the top page goes
  ['log out', (l) => l.w.ARENA_LOG_OUT(), 'logout', ['assign', `${BACK}&logout=1`]],
  ['the guard stopped a file', (l) => l.w.TEST.leaveWhenFree('the guard stopped a file'), 'guard', ['replace', BACK]],
  ['the code did not load', (l) => l.w.ARENA_RELOGIN('arena-client.js did not load'), 'guard', ['replace', BACK]],
  ['a changed guard was refused', (l) => { l.w.TEST.guardRefused(); l.beat(); }, 'release', ['replace', BACK]],
  ['Sign in at the new version', signIn, 'release', ['replace', BACK]],
  ['Sign in at the new version, inside the 120 s', (l) => { l.session.setItem('arena.relogin.at', String(Date.now())); signIn(l); }, 'release', ['assign', BACK]],
  ['the link when the code did not load', (l) => { l.w.TEST.codeMissing(); l.find((e) => e.id === 'arena-open-login').tap(); }, 'again', ['own', BACK]],
  ['Sign in at the test sats', (l) => { l.w.TEST.testSats(); l.find((e) => e.className === 'dep-notice-go').tap(); }, 'sats', ['own', `${LOGIN_AT}/login.html?net=testnet`]],
];

test('#5414 as the top page every way to the sign-in goes where it always went', () => {
  for (const [name, go, , to] of WAYS) { const l = lobby({ frame: null }); go(l); l.tick(); assert.deepEqual(l.log, [to], name); assert.equal(l.link(), null, name); }
  const l = lobby({ frame: null, back: null }); l.w.ARENA_LOG_OUT(); assert.deepEqual(l.log, [['reload']]); assert.equal(l.w.ARENA_RELOGIN('x'), false);
});

test('#5414 in the login page\'s frame every way asks that page once and moves nothing; answered, nothing more', () => {
  for (const [name, go, why] of WAYS) {
    const l = lobby(); go(l);
    assert.deepEqual(l.log.map((x) => x.slice(0, 3)), [['ask', { t: 'arena-stage/1', ask: 'login', why }, LOGIN_AT]], name);
    if (why === 'logout') assert.deepEqual(l.log[0].slice(3), [null, null], 'the keys are gone before it asks');
    l.say({ t: 'arena-stage-answer/1', ask: 'login', ok: true }); l.tick();
    assert.equal(l.link(), null, name); assert.equal(l.log.length, 1, name);
  }
});

test('#5414 no answer, or a refusal: a link for a tap in the whole window, never a move of the frame', () => {
  for (const [name, go, why, [, to]] of WAYS) {
    const l = lobby(); go(l); assert.equal(l.link(), null, name);
    // what somebody else says, or the page about something else, is no answer
    const yes = { t: 'arena-stage-answer/1', ask: 'login', ok: true };
    l.say(yes, { source: {} }); l.say(yes, { origin: NODE }); l.say({ ...yes, ask: 'place' }); l.say(null);
    l.tick(); assert.equal(l.log.length, 1, name);
    assert.deepEqual([l.link().href, l.link().target], [to, '_top'], name);
    if (why === 'logout') assert.equal(l.w.ARENA_NO_SEED_AT_START, true, 'no timer mints an account behind it');
  }
  const l = lobby(); l.w.ARENA_LOG_OUT(); l.say({ t: 'arena-stage-answer/1', ask: 'login', ok: false, why: 'reason' }); assert.equal(l.link().target, '_top', 'refused: at once');
  l.w.ARENA_LOG_OUT(); assert.equal(l.log.length, 2, 'and asked again on the next tap'); l.tick();
  assert.equal(l.body.all().filter((e) => e.id === 'arena-to-login').length, 1, 'one link');
});

test('#5414 a double tap asks once, the 120 s brake stays, and a lost or foreign way back is never the link', () => {
  const l = lobby(); l.w.ARENA_LOG_OUT(); l.w.ARENA_LOG_OUT(); assert.equal(l.log.length, 1);
  const r = lobby(); assert.equal(r.w.ARENA_RELOGIN('x'), true); r.tick(); assert.equal(r.w.ARENA_RELOGIN('x'), false); assert.equal(r.log.length, 1);
  for (const back of [null, 'https://evil.example/login.html']) { const m = lobby({ back }); m.w.ARENA_LOG_OUT(); m.tick(); assert.equal(m.link().href, `${LOGIN_AT}/login.html?logout=1`, String(back)); }
});

test('#5414 a parent that is not the login page is asked nothing', () => {
  for (const [name, go] of WAYS) {
    const l = lobby({ frame: 'https://evil.example' }); assert.equal(l.w.ARENA_TO_LOGIN, undefined);
    go(l); l.tick(); assert.ok(!l.log.some((x) => x[0] === 'ask' && x[1].t === 'arena-stage/1'), name);
  }
});

// ---- THE BROWSER TAKES THE GUARD AWAY UNDER THE OPEN PAGE (kanban #8372): the page's first script hears it. The guard's going is the browser's own event ----
const DROPPED = /^Your browser dropped the check of this page’s files\. If money was under way, wait a minute, then sign in once more\./, GAMES_Z = ['arena-play-frame', 'arena-client'].map((id) => Number(new RegExp(`#${id} \\{[^}]*z-index: (\\d+)`).exec(PAGE)[1]));
const SITE = `${NODE}/site/`, KEPT = BACK, DEFAULT = `${LOGIN_AT}/login.html`, PLACES = [{}, { frame: null }];   // framed by the login page, and as the top page
function guardedLobby({ judged = true, ...o } = {}) {   // judged false: not yet where the page reads the kept login address
  const heard = [], ways = [], sw = { controller: { scriptURL: `${SITE}verify-sw.js` }, addEventListener: (n, f) => { if (n === 'controllerchange') heard.push(f); } };
  const l = lobby({ ...o, sw, navigation: { addEventListener: (n, f) => { if (n === 'navigate') ways.push(f); } } }), doc = l.w.document, El = l.body.constructor, root = new El('html');
  if (judged) vm.runInContext(part('    (function () {\n      var S = window.ARENA_BROWSER_STORE(); if (!S) return;', '    // NO PRIVATE DESTINATION FROM A PUBLIC PAGE'), l.w);
  root.appendChild(l.body); l.body.appendChild(new El('div')).id = 'arena-games'; Object.assign(doc, { documentElement: root, readyState: 'complete', getElementById: (id) => root.all().find((e) => e.id === id) || null });
  const all = () => root.all().filter((e) => e.id === 'arena-guard-gone');
  // the page goes somewhere (the Navigation API's event, sent before the load): true when the load was stopped
  l.goes = (url, { userInitiated = false, sameDocument = false } = {}) => { let stopped = false; for (const f of ways) f({ cancelable: true, userInitiated, destination: { url, sameDocument }, preventDefault: () => { stopped = true; } }); return stopped; };
  l.stops = 0; l.w.stop = () => { l.stops++; };
  l.change = (controller) => { sw.controller = controller; for (const f of heard) f(); };
  l.lose = () => { l.store.m.clear(); l.change(null); };   // the cleaning takes what the page wrote as well
  return Object.assign(l, { later: () => { l.beat(); l.tick(); }, went: () => l.log.map((x) => x.slice(0, 3)), boxes: () => all().length, words: () => all()[0].kids[0].textContent, covers: () => /inset:0;/.test(all()[0].style.cssText), inside: () => all()[0].up.id || all()[0].up.tag, over: () => Number(/z-index:(\d+)/.exec(all()[0].style.cssText)[1]), link8372: () => all()[0].kids[1] });
}

test('#8372 the guard goes under the open lobby, a game or a payment: one line with the way to sign in, and nothing by itself', () => {
  for (const busy of [false, true]) {
    const l = guardedLobby(); l.w.ARENA_BUSY = () => busy; l.lose(); l.later(); l.change(null);
    assert.deepEqual(l.went(), [], 'nothing moves'); assert.equal(l.boxes(), 1, 'one line'); assert.match(l.words(), DROPPED); assert.equal(l.covers(), false); assert.equal(l.stops, 0, 'what is under way goes on');
    assert.equal(l.inside(), 'arena-games', 'part of the lobby: seen with it, gone with it when a game opens in the page'); assert.ok(l.over() < Math.min(...GAMES_Z), 'nor above a game from anywhere else');
    assert.deepEqual([l.link8372().textContent, l.link8372().href, l.link8372().target], ['Sign in', KEPT, '_top']);
  }
  const n = guardedLobby(); n.change({ scriptURL: `${SITE}verify-sw.js` }); assert.equal(n.boxes(), 0, 'a new guard in the old one\'s place is no loss');
});

test('#8372 the guard is gone and the page would load itself anew, by a tap or by itself: stopped each time, the words cover it, and nothing is cut off', () => {
  for (const o of PLACES) for (const userInitiated of [true, false]) {
    const l = guardedLobby(o); assert.equal(l.goes(SITE, { userInitiated }), false, 'with the guard: as ever'); l.lose();
    for (let i = 0; i < 3; i++) assert.equal(l.goes(`${SITE}?net=testnet`, { userInitiated }), true, 'never the node\'s page');
    l.later(); assert.deepEqual(l.went(), [], 'no loop'); assert.equal(l.boxes(), 1); assert.equal(l.covers(), true); assert.equal(l.inside(), 'html', 'of the page, not of the lobby'); assert.ok(l.over() > Math.max(...GAMES_Z), 'above an open game'); l.change(null); assert.equal(l.covers(), true, 'and stays'); assert.equal(l.link8372().href, KEPT); assert.equal(l.stops, 0, 'what is under way goes on');
    assert.equal(l.goes(KEPT), false, 'the login page'); assert.equal(l.goes(`${SITE}#x`, { sameDocument: true }), false, 'the same page'); assert.equal(l.goes('https://other.example/play/1'), false);
  }
});

test('#8372 the guard goes while the page still loads: the loading stops, the words cover it, the link is only ever a login page of ours', () => {
  for (const [o, to] of [[{}, KEPT], [{ back: null }, DEFAULT], [{ back: 'https://evil.example/login.html' }, DEFAULT]]) {
    const l = guardedLobby(o); l.w.document.readyState = 'loading'; l.lose(); assert.equal(l.stops, 1); assert.equal(l.covers(), true); assert.match(l.words(), DROPPED); assert.equal(l.link8372().href, to); assert.deepEqual(l.went(), []);
  }
});

test('#8372 the guard goes before the page has read the kept address: the link is the known login page', () => {
  for (const o of PLACES) { const l = guardedLobby({ ...o, judged: false }); l.w.document.readyState = 'loading'; l.lose(); assert.equal(l.covers(), true); assert.equal(l.link8372().href, DEFAULT); assert.equal(l.link8372().target, '_top'); assert.equal(l.stops, 1); }
});

test('#8372 log out once the guard is gone: the login page is told to log out, though the cleaning took its address', () => {
  const l = guardedLobby(); l.lose(); l.w.ARENA_LOG_OUT(); assert.deepEqual(l.went(), [['ask', { t: 'arena-stage/1', ask: 'login', why: 'logout' }, LOGIN_AT]]); l.tick(); assert.equal(l.link().href, `${BACK}&logout=1`);
  const t = guardedLobby({ frame: null }); t.lose(); t.w.ARENA_LOG_OUT(); assert.deepEqual(t.log, [['assign', `${BACK}&logout=1`]]);
});

test('#8372 no file of the node is loaded late without the guard: the stake client, the curve, its worker and the Nostr part stop with the words', async () => {
  for (const there of [true, false]) {
    const l = guardedLobby(), asked = [], w = l.w, el = w.document.createElement; if (!there) l.lose();
    w.document.createElement = (t) => { const e = el(t); if (t === 'script') Object.defineProperty(e, 'src', { set: (u) => asked.push(u) }); return e; };
    Object.assign(w, { performance, WebAssembly: { compileStreaming: async (r) => r }, fetch: async (u) => { asked.push(String(u)); return {}; }, load: async (u) => { asked.push(u); return { default: async (c) => { if (!c) asked.push('the wasm'); } }; }, unityStartSettled: async () => {}, setTimeout: () => 0, clearTimeout: () => {},
      Blob: class { constructor(x) { this.x = x[0]; } }, Worker: class { constructor() { asked.push('a worker with the curve'); } postMessage() {} } });
    w.URL = Object.assign(function (...a) { return new URL(...a); }, { createObjectURL: () => 'blob:' }); w.document.head = w.document.body;
    w.ARENA_CURVE = true; vm.runInContext(part('    (function () {\n      var pending = null, tries = 0;', '  </script>'), w); w.ARENA_CURVE = null; const curve = w.ARENA_CURVE_AGAIN();
    vm.runInContext(part('    window.ARENA_NOSTR_LOAD = (() => {', '    (function () {\n      const $ = '), w); const why = (p) => p.then(() => 'LOADED', (e) => e.message), nostr = w.ARENA_NOSTR_LOAD(), nostrSays = why(nostr);
    vm.runInContext(`${part('  const lockWasm = () => ', '  // NOT WHILE A FREE ROUND OPENS').replace("import('./blwp_lock_client.js')", "load('blwp_lock_client.js')")} window.TEST.lock = lockWasm;`, w); const lock = w.TEST.lock(), lockSays = why(lock);
    vm.runInContext(`${part('    window.ARENA_VERIFY_MANY = (() => {', '\n    })();')}\n    })();`, w);
    if (there) { await lock; assert.deepEqual(asked, ['arena-curve.js', 'arena-nostr.js', 'a worker with the curve', 'blwp_lock_client.js', 'the wasm'], 'the guard is there: as ever'); continue; }
    await new Promise((ok) => setImmediate(ok)); assert.deepEqual(asked, [], 'nothing is asked for');
    assert.equal(await curve, false); assert.match(await nostrSays, DROPPED); assert.match(await lockSays, DROPPED);
  }
});
