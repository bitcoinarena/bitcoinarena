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
