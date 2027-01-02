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
import { markSeedRecover, seedRecovers } from '../src/page-lock.js';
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
async function open(hash, { referrer = '', node = NODE, framed = false, search = searchOf(hash), parents, onTop = true, kept = signedIn(), said = [] } = {}) {
  const replaced = [], wiped = []; let asked = 0, cleared = 0;
  const el = { textContent: '', className: '', style: {}, kids: [], appendChild(c) { this.kids.push(c); } };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { asked++; setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 52, selfHash: m.selfHash }), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {}; win.parent = framed ? { postMessage: (m, to) => said.push([m, to, kept.local.getItem('arena.seeds')]) } : win; win.top = !framed ? win : onTop ? win.parent : {};
  const at = new URL(node);
  vm.runInNewContext(SCRIPT, { ...BROWSER, window: win, document: { referrer, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => { cleared++; return true; } },
    location: { hash, search, ...(parents ? { ancestorOrigins: parents } : {}), origin: at.origin, hostname: at.hostname, pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: () => {} },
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

// ---- THE LOGIN PAGE'S OWN FRAME (kanban #5414, verify-stage.js): the login page is the direct parent and the top, and only a pocket's hand-over is taken ----
const IN_FRAME = { referrer: `${LOGIN}/`, framed: true, parents: [LOGIN] };
const marked = (r) => state(r).replace(/("arena\.pocket\.signin",)"[0-9a-f]{16}"/g, '$1"a mark"');   // each sign-in has a random mark of its own (#8249)
test('#5414 framed by the login page a pocket\'s hand-over opens the lobby, as in a window of its own', async () => {
  const r = await open(pocketOf(LOGIN), IN_FRAME), alone = await open(pocketOf(LOGIN), { referrer: `${LOGIN}/` });
  assert.deepEqual(r.replaced, ['./']); assert.equal(r.el.kids.length, 0); assert.equal(marked(r), marked(alone)); assert.equal(r.local.m.has('arena.nwc'), false); assert.equal(r.session.m.get('arena.player.seed'), HELD);
  assert.deepEqual((await open(link({ pocket: 1, back: `${LOGIN}/login.html`, search: '?game=next-block' }), IN_FRAME)).replaced, ['./?game=next-block']);
});
test('#5414 framed, a hand-over with a seed or a wallet connection keeps, starts and forgets nothing; the way on leads out of the frame', async () => {
  const nwc = `nostr+walletconnect://${'12'.repeat(32)}?relay=x`, back = `${LOGIN}/login.html`;
  for (const o of [{ seed: GIVEN }, { pocket: 1, seed: GIVEN }, { pocket: 1, nwc }, { pocket: 1, seed: null }, { pocket: '1' }, {}]) { const r = await open(link({ back, ...o }), IN_FRAME); refused(r, SIGN_IN, JSON.stringify(o)); assert.equal(r.el.kids[0].target, '_top'); }
  assert.equal((await open(link({ back, seed: GIVEN }), { referrer: `${LOGIN}/` })).session.m.get('arena.player.seed'), GIVEN, 'as a page of its own: as before');
});
test('#5414 framed by anybody else, by a login page that is not the top, or where the browser does not say: refused', async () => {
  for (const [why, o] of Object.entries({ 'another parent': { parents: [OTHER] }, 'another parent, another sender': { parents: [OTHER], referrer: `${OTHER}/` }, 'the login page in another\'s frame': { parents: [LOGIN, OTHER], onTop: false }, 'two parents': { parents: [LOGIN, LOGIN], onTop: false },
    'not the top': { onTop: false }, 'another sender': { referrer: `${OTHER}/` }, 'no sender': { referrer: '' }, 'no word of the browser': { parents: undefined }, 'none named': { parents: [] }, 'another fragment': { search: searchOf(pocketOf(OTHER)) } }))
    refused(await open(pocketOf(LOGIN), { ...IN_FRAME, ...o }), SIGN_IN, why);
});
test('#5414 framed, a log out is not taken: the lobby forgets its login by itself', async () => {
  const r = await open(`#arena-logout=${encodeURIComponent(`${LOGIN}/login.html?logout=1`)}`, { ...IN_FRAME, search: '' });
  assert.equal(state(r), state(signedIn())); assert.deepEqual(r.replaced, []); assert.match(r.el.textContent, /^Nothing was changed here/);
});

// ---- THE POCKET'S SEED OF THE LOGIN PAGE (kanban #8110): in its frame the page takes the handed seed; nowhere else ----
const handed = (more = {}) => link({ pocket: 1, pocketSeed: GIVEN, wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html`, back: `${LOGIN}/login.html`, ...more });
const tabOf = (session = {}, local = {}) => ({ session: store(session), local: store(local) });
const holds = (r) => [r.session.getItem('arena.player.seed'), r.session.getItem('arena.player.seed.from'), r.session.getItem('arena.player.seed.recover')];

test('#8110 framed, an empty tab takes the handed pocket seed; one kept from before is marked to recover', async () => {
  const again = await open(handed({ pocketAgain: true }), { ...IN_FRAME, kept: tabOf() });
  assert.deepEqual(again.replaced, ['./']);
  assert.deepEqual(holds(again), [GIVEN, 'pocket', '1']);
  assert.equal(again.local.getItem('arena.seeds'), null);
  assert.deepEqual(holds(await open(handed(), { ...IN_FRAME, kept: tabOf() })), [GIVEN, 'pocket', null]);
});

test('#8110 framed, the tab holds the same pocket seed: nothing changes, no mark', async () => {
  const r = await open(handed({ pocketAgain: true }), { ...IN_FRAME, kept: tabOf({ 'arena.player.seed': GIVEN, 'arena.player.seed.from': 'pocket' }) });
  assert.deepEqual(holds(r), [GIVEN, 'pocket', null]);
  assert.equal(r.local.getItem('arena.seeds'), null);
});

test('#8110 framed, the tab holds another pocket seed: it is in the kept list before the handed one takes its place', async () => {
  const session = { 'arena.player.seed': HELD, 'arena.player.seed.from': 'pocket' };
  const r = await open(handed({ pocketAgain: true }), { ...IN_FRAME, kept: tabOf(session, { 'arena.seeds': JSON.stringify([{ hex: '22'.repeat(32), from: 'imported' }]) }) });
  assert.deepEqual(holds(r), [GIVEN, 'pocket', '1']);
  const list = JSON.parse(r.local.getItem('arena.seeds'));
  assert.deepEqual(list.map((e) => [e.hex, e.from]), [['22'.repeat(32), 'imported'], [HELD, 'pocket']]);
  assert.equal(typeof list[1].at, 'number');
  const known = [{ hex: HELD, from: 'pocket', player: 'kept-player', at: 7 }];
  const k = await open(handed(), { ...IN_FRAME, kept: tabOf(session, { 'arena.seeds': JSON.stringify(known) }) });
  assert.deepEqual(holds(k), [GIVEN, 'pocket', null]);
  assert.deepEqual(JSON.parse(k.local.getItem('arena.seeds')), known);
});

test('#8110 framed, the kept list cannot be read or written: the held seed stays', async () => {
  const session = { 'arena.player.seed': HELD, 'arena.player.seed.from': 'pocket' };
  for (const [why, break_] of Object.entries({
    'a list that does not parse': (l) => l.m.set('arena.seeds', '{'),
    'not a list': (l) => l.m.set('arena.seeds', '{}'),
    'a write that throws': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k === 'arena.seeds') throw new Error('full'); set(k, v); }; },
    'a write that is not kept': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k !== 'arena.seeds') set(k, v); }; },
  })) {
    const kept = tabOf(session); break_(kept.local);
    const r = await open(handed({ pocketAgain: true }), { ...IN_FRAME, kept });
    assert.deepEqual(r.replaced, ['./'], why);
    assert.deepEqual(holds(r), [HELD, 'pocket', null], why);
  }
});

test('#8110 not in a frame the handed pocket seed is ignored: a seed of its own, as before', async () => {
  const r = await open(handed({ pocketAgain: true }), { referrer: `${LOGIN}/`, kept: tabOf() });
  const [seed, from, mark] = holds(r);
  assert.match(seed, /^[0-9a-f]{64}$/); assert.notEqual(seed, GIVEN);
  assert.deepEqual([from, mark], ['pocket', null]);
  const own = await open(handed({ pocketAgain: true }), { referrer: `${LOGIN}/`, kept: tabOf({ 'arena.player.seed': HELD, 'arena.player.seed.from': 'pocket' }) });
  assert.deepEqual(holds(own), [HELD, 'pocket', null]);
  assert.equal(own.local.getItem('arena.seeds'), null);
});


// ---- THE OTHER POCKETS OF THIS PLAYER (kanban #8110): after a quit the login page hands them too; they go into the kept list, where the lobby collects them ----
const E1 = '71'.repeat(32), E2 = '72'.repeat(32), PLAYER = '9c'.repeat(32), bytesOf = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const more = (o = {}) => handed({ pocketAgain: true, pocketMore: [E1, E2], pocketPlayer: PLAYER, ...o });
const seeds = (r) => JSON.parse(r.local.getItem('arena.seeds') || 'null');
const recovers = (r, h) => seedRecovers(r.local, bytesOf(h));

test('#8110 framed, the other pockets go into the kept list as this player\'s, each to be recovered; the tab\'s own is not among them', async () => {
  const r = await open(more({ pocketMore: [E1, GIVEN, E2] }), { ...IN_FRAME, kept: tabOf() });
  assert.deepEqual(r.replaced, ['./']); assert.deepEqual(holds(r), [GIVEN, 'pocket', '1']);
  assert.deepEqual(seeds(r).map(({ at, ...e }) => [e, typeof at]), [E1, E2].map((hex) => [{ hex, from: 'pocket', player: PLAYER }, 'number']));
  assert.deepEqual([E1, E2, GIVEN].map((h) => recovers(r, h)), [true, true, false]);
  const real = store({}); for (const h of [E1, E2]) markSeedRecover(real, h);
  assert.deepEqual([...r.local.m.keys()].filter((k) => k.startsWith('arena.recover.')).sort(), [...real.m.keys()].sort(), 'the lobby\'s own key');
});

test('#8110 framed, a pocket already in the kept list is not doubled nor marked; a missing player is filled in, another player\'s entry and an imported one are never changed', async () => {
  const at = 7, listed = [{ hex: E1, from: 'pocket', at }, { hex: E2, from: 'pocket', player: 'aa'.repeat(32), at }];
  const r = await open(more(), { ...IN_FRAME, kept: tabOf({}, { 'arena.seeds': JSON.stringify(listed) }) });
  assert.deepEqual(seeds(r), [{ ...listed[0], player: PLAYER }, listed[1]]);
  assert.deepEqual([recovers(r, E1), recovers(r, E2)], [false, false]);
  const imported = [{ hex: E1, from: 'imported' }], i = await open(more({ pocketMore: [E1] }), { ...IN_FRAME, kept: tabOf({}, { 'arena.seeds': JSON.stringify(imported) }) });
  assert.deepEqual(seeds(i), imported);
});

test('#8110 framed, a kept list that does not read or write: nothing of it changes, no mark, and the lobby opens', async () => {
  for (const [why, break_] of Object.entries({
    'does not parse': (l) => l.m.set('arena.seeds', '{'), 'not a list': (l) => l.m.set('arena.seeds', '{}'),
    'a write that throws': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k === 'arena.seeds') throw new Error('full'); set(k, v); }; },
    'a write that is not kept': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k !== 'arena.seeds') set(k, v); }; },
    'a mark that is not kept': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k.startsWith('arena.recover.')) throw new Error('full'); set(k, v); }; },
  })) {
    const kept = tabOf(); break_(kept.local); const before = kept.local.getItem('arena.seeds');
    const r = await open(more(), { ...IN_FRAME, kept });
    assert.deepEqual(r.replaced, ['./'], why); assert.deepEqual(holds(r), [GIVEN, 'pocket', '1'], why);
    assert.equal(r.local.getItem('arena.seeds'), before, why); assert.ok(![...r.local.m.keys()].some((k) => k.startsWith('arena.recover.')), why);
  }
});

test('#8110 the other pockets are taken in the frame only, only well formed, and without them nothing is kept', async () => {
  for (const [o, how] of [[{}, { referrer: `${LOGIN}/` }], [{ pocketSeed: undefined }, IN_FRAME], [{ pocketMore: 'x' }, IN_FRAME], [{ pocketMore: [] }, IN_FRAME], [{ pocketMore: ['x', null] }, IN_FRAME], [{ pocketPlayer: 'x' }, IN_FRAME]]) {
    const r = await open(more(o), { ...how, kept: tabOf() });
    assert.deepEqual(r.replaced, ['./']); assert.deepEqual(JSON.parse(r.local.getItem('arena.seeds') || '[]').filter((x) => x.hex !== r.session.getItem('arena.player.seed')), [], JSON.stringify(Object.keys(o)));
  }
});

test('#8110 the frame says the word after it kept the others, and not when the write failed, and not without pocketMore', async () => {
  // the print the login page knows this tab's pocket by (index.html, ARENA_STAGE_POCKET)
  const print = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(GIVEN))).toString('hex').slice(0, 16);
  const word = { t: 'arena-stage/1', ask: 'pocket', print };
  const says = async (o, kept = tabOf()) => { const said = []; const r = await open(more(o), { ...IN_FRAME, kept, said }); assert.deepEqual(r.replaced, ['./']); return said.filter(([m]) => m && m.t === 'arena-stage/1'); };
  const first = await says({});
  assert.deepEqual(first.map(([m, to]) => [JSON.parse(JSON.stringify(m)), to]), [[word, LOGIN]], 'once, to the login page only');
  assert.deepEqual(JSON.parse(first[0][2]).map((e) => e.hex), [E1, E2], 'the list was written before the word');
  // nothing had to be written: they are there already, or nothing is left of them
  assert.equal((await says({}, tabOf({}, { 'arena.seeds': JSON.stringify([{ hex: E1, from: 'pocket', player: PLAYER }, { hex: E2, from: 'pocket', player: PLAYER }]) }))).length, 1);
  for (const pocketMore of [[GIVEN], ['x', null], []]) assert.equal((await says({ pocketMore })).length, 1, JSON.stringify(pocketMore));
  for (const [why, break_] of Object.entries({
    'does not parse': (l) => l.m.set('arena.seeds', '{'), 'not a list': (l) => l.m.set('arena.seeds', '{}'),
    'a write that throws': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k === 'arena.seeds') throw new Error('full'); set(k, v); }; },
    'a write that is not kept': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k !== 'arena.seeds') set(k, v); }; },
    'a mark that is not kept': (l) => { const set = l.setItem; l.setItem = (k, v) => { if (k.startsWith('arena.recover.')) throw new Error('full'); set(k, v); }; },
  })) { const kept = tabOf(); break_(kept.local); assert.deepEqual(await says({}, kept), [], why); }
  for (const pocketMore of [undefined, 'x']) assert.deepEqual(await says({ pocketMore }), [], String(pocketMore));
});

test('#8375 the note of this tab\'s seed: drawn just now, its point, or neither; a seed that could not be taken gets none of its own', async () => {
  const note = async (o, kept = tabOf()) => { const r = await open(handed(o), { ...IN_FRAME, kept }); assert.ok(!r.session.getItem('arena.player.seed.born').includes(GIVEN), 'never the seed'); return JSON.parse(r.session.getItem('arena.player.seed.born')); }, OF = GIVEN.slice(0, 16), pocketBorn = { federation: 'fe'.repeat(32), n: 7 };
  assert.deepEqual(await note({}), { of: OF }); assert.deepEqual(await note({ pocketAgain: true }), { of: OF, n: 0 }, 'an old login page, or no point: not counted for'); assert.deepEqual(await note({ pocketAgain: true, pocketBorn }), { of: OF, ...pocketBorn });
  assert.deepEqual(await note({ pocketAgain: true }, tabOf({ 'arena.player.seed': GIVEN, 'arena.player.seed.from': 'pocket', 'arena.player.seed.born': JSON.stringify({ of: OF, ...pocketBorn }) })), { of: OF, n: 0 }, 'a void one is gone from the tab too');
});
