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
import { shortWalletOf } from '../src/bip39.js';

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

test('#4887 the login page: sign-in and create without a connection field, the login remembered and opened, Log out on both origins, NWC handed over', () => {
  const js = read('../src/verify-page.js'), html = read('../src/verify-page.html');
  for (const id of ['name', 'pin', 'signin', 'create', 'remember', 'bar-logout', 'nodes-logout']) assert.match(html, new RegExp(`id="${id}"`), id);
  // kanban #8438: sign-in no longer asks for a wallet connection (the deposit window offers it); without the field the form still sends
  assert.ok(!html.includes('id="nwc-in"') && !html.includes('id="nwc-box"'), 'no connection field on the login page');
  const typed = js.match(/^ *const typedNwc = .*$/m)[0];
  assert.deepEqual(new Function('$', 'parseConnection', `${typed}\nreturn typedNwc();`)(() => null, () => ({ ok: false, why: 'x' })), { uri: null });
  assert.match(js, /found = await servers\(\); made = await W\.createPortableWallet\(\{ name, pin, seed: s, servers: found, fewOk: onTestnet\(\), onStep: step, nwc, entropy: w\.entropy \? hex\(w\.entropy\) : null \}\)/);
  assert.match(js, /W\.resharePortableWallet\(\{ name, pin, signedIn: r, servers: set, onStep: \(x, d\) => st\.step\(x, d\), \.\.\.\(newNwc \? \{ nwc: newNwc \} : \{\}\) \}\)/);
  assert.match(js, /nwc = newNwc \|\| r\.nwc \|\| null;/);
  assert.match(js, /await rememberLogin\(rememberKv, \{ seed: s, nwc, \.\.\.knownOf\(s\) \}\)/);
  assert.match(js, /signed\(r\.seed, 'Signed in - remembered on this device/);
  assert.match(js, /loggingOut \? logoutArrives\(\{ search: location\.search, kvs: \[\(\) => rememberKv, /);
  // kanban #4895, #5086: the seed and the connection go through handoverWallet - as before with the pocket flag off, neither with it on
  assert.match(js, /\.\.\.handoverWallet\(\{ on: pocketOn, seedHex: hex\(who\), nwc, free \}\),\n[^\n]*#8379[^\n]*\n\s+\.\.\.\(pocketOn \? \{ pocketPlayer: [^\n]*? \} : \{\}\), \.\.\.\(justCreated \? \{ welcome: true \} : \{\}\), list: c\.listText/);
  assert.match(readFileSync(new URL('../src/verify-pocket.js', import.meta.url), 'utf8'), /return \{ seed: seedHex, \.\.\.\(nwc \? \{ nwc \} : \{\}\) \};/);
  assert.match(js, /#arena-logout=\$\{encodeURIComponent\(here\)\}/);
});

test('#8435 the remembered login: the same wallet remembered again keeps its words\' bytes, another wallet never takes them over', async () => {
  const kv = mapKv(), entropy = '11'.repeat(16), { seed } = shortWalletOf(new Uint8Array(16).fill(0x11));
  await rememberLogin(kv, { seed, entropy, derived: true });
  await rememberLogin(kv, { seed, nwc: NWC });
  const again = await recallLogin(kv);
  assert.deepEqual([again.entropy, again.derived, again.nwc], [entropy, true, NWC]);
  await rememberLogin(kv, { seed: new Uint8Array(32).fill(5) });
  const other = await recallLogin(kv);
  assert.deepEqual([other.entropy, other.derived], [null, false]);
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

// kanban #8232: a log out never takes a pocket's only key (made-up seeds); both functions run for real
const POCKET = 'c1'.repeat(32), BROUGHT = 'd2'.repeat(32), PLAYER = 'A'.repeat(64), HELD = (h) => `arena.seed.held.${h.slice(0, 16)}`;
const WALLET_KEYS = ['arena.wallet.sealed', 'arena.wallet.frame', 'arena.wallet.login'];
const LOG_OUTS = [
  ['ARENA_LOG_OUT', '../../../src/arena-ui/index.html', /(window\.ARENA_LOG_OUT = \(\) => \{[\s\S]*?\n  \};)/],
  ['ARENA_LOGOUT_HERE', '../../../src/arena-ui/verify-sw.html', /(window\.ARENA_LOGOUT_HERE = \(\) => \{[\s\S]*?\n\};)/],
];
const logOut = ([name, file, re], { list, seed = POCKET, from = 'pocket', throws = null }) => {
  const localStorage = storage({ ...(list === undefined ? {} : { 'arena.seeds': typeof list === 'string' ? list : JSON.stringify(list) }), [HELD(POCKET)]: '{}', [HELD(BROUGHT)]: '{}', 'arena.nwc': NWC, 'arena.login.back': 'https://x/', 'arena.other': 'stays',
    ...Object.fromEntries(WALLET_KEYS.map((k) => [k, 'kept'])) });
  const real = { get: localStorage.getItem, set: localStorage.setItem };
  if (throws === 'set') localStorage.setItem = (k, v) => { if (k === 'arena.seeds') throw new Error('full'); real.set(k, v); };
  if (throws === 'get') localStorage.getItem = (k) => { if (k === 'arena.seeds') throw new Error('blocked'); return real.get(k); };
  if (throws === 'aside') localStorage.setItem = (k, v) => { if (k.startsWith('arena.seeds.broken.')) throw new Error('full'); real.set(k, v); };   // the copy cannot be written
  if (throws === 'lost') localStorage.setItem = (k, v) => { if (!k.startsWith('arena.seeds.broken.')) real.set(k, v); };   // the copy does not read back
  const sessionStorage = storage({ 'arena.player.seed': seed, 'arena.player.seed.from': from, 'arena.nostr.showWords': '1' });
  const ctx = vm.createContext({ window: { ARENA_BROWSER_STORE: () => localStorage }, localStorage, sessionStorage, JSON, String, Array, Date, URL, location: { assign() {}, reload() {} } });
  vm.runInContext(re.exec(read(file))[1], ctx); ctx.window[name]();
  return { L: localStorage.m, S: sessionStorage.m };
};
const entry = { hex: POCKET, from: 'pocket', player: PLAYER, at: 1 }, brought = { hex: BROUGHT, from: 'imported' };
const copies = (L) => [...L].filter(([k]) => /^arena\.seeds\.broken\.\d+$/.test(k)).map(([, v]) => v);

for (const f of LOG_OUTS) {
  test(`#8232 ${f[0]}: the pocket stays in the list with its player, the imported wallet goes, the tab and the wallet frame are forgotten`, () => {
    const { L, S } = logOut(f, { list: [entry, brought] });
    assert.deepEqual(JSON.parse(L.get('arena.seeds')), [entry]);
    assert.equal(S.has('arena.player.seed'), false);
    assert.equal(S.has('arena.player.seed.from'), false);
    assert.equal(L.has(HELD(POCKET)), false, 'the tab lets the pocket go');
    assert.equal(L.has(HELD(BROUGHT)), false);
    for (const k of [...WALLET_KEYS, 'arena.nwc', 'arena.login.back']) assert.equal(L.has(k), false, k);
    assert.equal(L.get('arena.other'), 'stays');
  });
  test(`#8232 ${f[0]}: a pocket the list lacks is added`, () => {
    for (const list of [[brought], undefined]) {
      const { L, S } = logOut(f, { list });
      const now = JSON.parse(L.get('arena.seeds'));
      assert.deepEqual(now.map((x) => [x.hex, x.from]), [[POCKET, 'pocket']]);
      assert.equal(typeof now[0].at, 'number');
      assert.equal(S.has('arena.player.seed'), false);
      assert.equal(L.has(HELD(POCKET)), false);
    }
  });
  test(`#8232 ${f[0]}: the list cannot be read or written: the tab keeps its pocket seed, the rest of the log out goes on`, () => {
    for (const how of [{ list: [brought], throws: 'set' }, { list: [entry], throws: 'get' }, { list: '{broken', throws: 'aside' }]) {
      const { L, S } = logOut(f, how);
      assert.equal(S.get('arena.player.seed'), POCKET, JSON.stringify(how));
      assert.equal(S.get('arena.player.seed.from'), 'pocket');
      assert.equal(S.has('arena.nostr.showWords'), false);
      assert.equal(S.get('arena.wallet.fresh'), '1');
      assert.equal(L.has(HELD(POCKET)), false);
      for (const k of [...WALLET_KEYS, 'arena.nwc', 'arena.login.back']) assert.equal(L.has(k), false, k);
      // what could not be read is not written over
      if (how.throws !== 'set') assert.equal(L.get('arena.seeds'), typeof how.list === 'string' ? how.list : JSON.stringify(how.list));
    }
  });
  test(`#8232 ${f[0]}: a tab that is no pocket is forgotten as before`, () => {
    const { L, S } = logOut(f, { list: [{ hex: POCKET, from: 'minted' }, brought, { hex: 'e3'.repeat(32), from: 'made' }], from: 'minted' });
    assert.deepEqual(JSON.parse(L.get('arena.seeds')).map((x) => x.hex), ['e3'.repeat(32)]);
    assert.equal(S.has('arena.player.seed'), false);
    assert.equal(L.has(HELD(POCKET)), false);
    // and where its list cannot be written, nothing at all is removed, as before
    const full = logOut(f, { list: [brought], from: 'minted', throws: 'set' });
    assert.equal(full.S.get('arena.player.seed'), POCKET);
    assert.equal(full.L.get('arena.nwc'), NWC);
  });
}

// kanban #8232, a critic's finds: after the log out the kept pocket is nobody's wallet. The page's own seed keeper (index.html) runs for real on what the log out left
const KEEPER = (() => { const h = read('../../../src/arena-ui/index.html'), at = h.indexOf('function arenaSeedKeeper('); return h.slice(at, h.indexOf('\n    }\n', at) + 6); })();
let tabs = 0; const keeper = (L, T) => new Function(`${KEEPER}\nreturn arenaSeedKeeper;`)()({ L, T, now: () => Date.now(), every() {}, on() {}, random: () => `tab${tabs++}` });
const LOGIN = 'https://arena-verify.github.io', FRAME = { 'arena.wallet.frame': `${LOGIN}/wallet.html`, 'arena.wallet.login': `${LOGIN}/login.html` };
const signedIn = (list, more = {}) => [storage({ 'arena.seeds': JSON.stringify(list), ...FRAME, 'arena.login.back': `${LOGIN}/verify.html`, ...more }), storage({ 'arena.player.seed': POCKET, 'arena.player.seed.from': 'pocket' })];
const out = ([name, file, re], L, T) => { const ctx = vm.createContext({ window: { ARENA_BROWSER_STORE: () => L }, localStorage: L, sessionStorage: T, JSON, String, Array, Date, URL, location: { assign() {}, reload() {} } });
  vm.runInContext(re.exec(read(file))[1], ctx); ctx.window[name](); };
const signsIn = (L) => { for (const [k, v] of Object.entries(FRAME)) L.setItem(k, v); };

for (const f of LOG_OUTS) {
  test(`#8232 ${f[0]}: a new tab without a sign-in takes no kept pocket as its wallet; the same player's next tab, signed in, takes it again`, () => {
    const [L, T] = signedIn([entry]); out(f, L, T);
    assert.deepEqual(JSON.parse(L.getItem('arena.seeds')), [entry], 'kept with its player, not marked');
    const stranger = storage(); keeper(L, stranger);
    assert.equal(stranger.getItem('arena.player.seed'), null, 'no wallet frame is kept: the pocket is not this tab\'s wallet');
    // the tab that logged out takes none either (it opens on the start screen)
    keeper(L, T); assert.equal(T.getItem('arena.player.seed'), null);
    // a sign-in writes the frame's keys; a new tab then takes the kept pocket as a pocket (pocket-lobby.js refuses it to another player by its mark)
    // kanban #8249: the sign-in alone does not say who it was; the pocket is taken once the browser has noted its player again
    signsIn(L); const early = storage(); keeper(L, early); assert.equal(early.getItem('arena.player.seed'), null);
    L.setItem('arena.pocket.player', PLAYER.toLowerCase()); const next = storage(); keeper(L, next);
    assert.deepEqual([next.getItem('arena.player.seed'), next.getItem('arena.player.seed.from')], [POCKET, 'pocket']);
  });
  test(`#8249 ${f[0]}: the log out forgets who was signed in`, () => {
    const [L, T] = signedIn([entry], { 'arena.pocket.player': PLAYER.toLowerCase(), 'arena.pocket.signin': 'ab'.repeat(8) }); out(f, L, T);
    assert.equal(L.getItem('arena.pocket.player'), null);
    assert.equal(L.getItem('arena.pocket.signin'), null, 'the sign-in\'s mark stays: a tab left open would still be the newest sign-in\'s');
  });
  test(`#8232 ${f[0]}: a pocket the log out keeps without its player's mark is taken by no tab, signed in or not`, () => {
    for (const list of [[], [{ hex: POCKET, from: 'pocket', at: 1 }]]) {
      const [L, T] = signedIn(list); out(f, L, T);
      const now = JSON.parse(L.getItem('arena.seeds'));
      assert.deepEqual(now.map((x) => [x.hex, x.from, x.out, 'player' in x]), [[POCKET, 'pocket', 1, false]]);
      const a = storage(); keeper(L, a); assert.equal(a.getItem('arena.player.seed'), null);
      signsIn(L); const b = storage(); keeper(L, b); assert.equal(b.getItem('arena.player.seed'), null, 'it waits for its owner\'s tap');
      assert.deepEqual(JSON.parse(L.getItem('arena.seeds')).map((x) => x.hex), [POCKET], 'and stays in the list');
    }
  });
  test(`#8232 ${f[0]}: a kept phrase that is no pocket is taken as before, with and without a wallet frame`, () => {
    for (const framed of [false, true]) {
      const L = storage({ 'arena.seeds': JSON.stringify([{ hex: BROUGHT, from: 'minted', at: 1 }, entry]), ...(framed ? FRAME : {}) }), tab = storage(); keeper(L, tab);
      assert.deepEqual([tab.getItem('arena.player.seed'), tab.getItem('arena.player.seed.from')], [BROUGHT, 'minted']);
    }
  });
  test(`#8232 ${f[0]}: the mark "a pocket was used here" outlives the wallet frame's address, and one that is there is not written over`, () => {
    const [L, T] = signedIn([entry]); out(f, L, T);
    assert.equal(L.getItem('arena.pocket.used'), 'frame'); assert.equal(L.getItem('arena.wallet.frame'), null);
    const [L2, T2] = signedIn([entry], { 'arena.pocket.used': '1798670000000' }); out(f, L2, T2);
    assert.equal(L2.getItem('arena.pocket.used'), '1798670000000');
    // no wallet frame was ever kept here: no mark is made
    const L3 = storage({ 'arena.seeds': '[]' }), T3 = storage({ 'arena.player.seed': POCKET, 'arena.player.seed.from': 'minted' }); out(f, L3, T3);
    assert.equal(L3.getItem('arena.pocket.used'), null);
  });
}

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
  assert.match(js, /const showWords = \(s, words = null, \{ created = true, taken = \(\) => \{\} \} = \{\}\) => \{/);
  assert.match(js, /if \(created\) justCreated = true; taken\(\); signed\(s, created \? 'Account created\.' : 'Opened with your Nostr account\.'\);/);
  assert.match(js, /if \(made\.seed\) \{ nwc = made\.nwc; if \(made\.entropy\) knowWords\(made\.seed, made\); showWords\(made\.seed, wordsMade\.get\(hex\(made\.seed\)\) \|\| null\); \}\n\s+else showWords\(w\.seed, w\.words\);/, 'Create names no `created`: it is one');
  assert.match(js, /const created = !!\(more && more\.created\); if \(more && more\.unused\) \{[^}]*\} if \(!made && created\) justCreated = true; if \(made\)/, 'a new Nostr wallet whose words are not shown is created all the same (#8435)');
  assert.match(js, /if \(made\) \{ \$\('words-note'\)\.className = 'hidden'; showWords\(s, null, more\); \}/);
  assert.match(read('../src/verify-nostr.js'), /const created = got\.created \|\| [\s\S]{0,2000}?finish\(got\.seed, show, \{ created, /, 'a Nostr login that made the wallet says so');
  assert.match(js, /\.\.\.\(justCreated \? \{ welcome: true \} : \{\}\), list: c\.listText,/);   // kanban #4895 part 4: the welcome comes in pocket mode too, and the lobby hands it on to the main wallet (ARENA_POCKET_SWEEP('welcome'))
  assert.match(sw, /if \(handover\.welcome === true && !localStorage\.getItem\('arena\.welcome\.pending'\)\) localStorage\.setItem\('arena\.welcome\.pending', '1'\);/);
});


// kanban #8241: a log out leaves no kept pocket that names no player for the next person, whichever tab logs out
import { pocketMode as cbMode } from '../src/pocket-lobby.js';
const CB2 = 'b7'.repeat(32);
for (const f of LOG_OUTS) {
  test(`#8241 CB1 ${f[0]}: another player's new tab gets no pocket of an OTHER tab of the player who logged out (entry without a player)`, () => {
    const [L, T] = signedIn([entry, { hex: CB2, from: 'pocket', at: 2 }]); out(f, L, T);
    L.setItem('arena.seeds', JSON.stringify(JSON.parse(L.getItem('arena.seeds')).filter((x) => x.hex === CB2)));
    signsIn(L); const b = storage(); keeper(L, b); assert.equal(b.getItem('arena.player.seed'), null);
  });
  test(`#8241 CB2 ${f[0]}: another player's new tab gets no pocket noted for the player who logged out`, () => {
    const [L, T] = signedIn([entry]); out(f, L, T); signsIn(L); const b = storage(); keeper(L, b); assert.equal(b.getItem('arena.player.seed'), null);
  });
  test(`#8241 CB3 control ${f[0]}: last week's entry, still signed in: a new tab takes it in pocket mode when it names the player, and not when it names nobody (kanban #8379)`, () => {
    const player = '0a'.repeat(32), [N] = signedIn([{ hex: POCKET, from: 'pocket' }]), n = storage(); N.setItem('arena.pocket.player', player); keeper(N, n); assert.equal(n.getItem('arena.player.seed'), null);
    const [L] = signedIn([{ hex: POCKET, from: 'pocket', player }]); L.setItem('arena.pocket.player', player); const b = storage(); keeper(L, b);
    assert.equal(b.getItem('arena.player.seed'), POCKET); assert.equal(cbMode({ session: b, local: L }), true);
  });
  test(`#8241 ${f[0]}: a log out in a tab WITHOUT a pocket marks a kept nameless pocket too, and leaves one that names its player alone`, () => {
    const nameless = { hex: CB2, from: 'pocket', at: 2 }, plain = { hex: 'e3'.repeat(32), from: 'made' };
    const { L } = logOut(f, { list: [nameless, entry, plain, brought], seed: 'f4'.repeat(32), from: 'minted' });
    assert.deepEqual(JSON.parse(L.get('arena.seeds')), [{ ...nameless, out: 1 }, entry, plain]);
  });
  // kanban #8262: a log out never writes over a list it could not read - every pocket's only key may be in that text
  const cut = `[{"hex":"${POCKET}","from":"pocket"},{"hex":"${CB2}","from":"pocket"`, noList = `{"a":1,"was":["${POCKET}","${CB2}"]}`;
  const other = { seed: 'f4'.repeat(32), from: 'minted' };
  const out1 = (L) => JSON.parse(L.get('arena.seeds')).map((x) => [x.hex, x.from, x.out]);
  test(`#8262 ${f[0]}: a list that does not parse, a pocket tab logs out: the text stands under arena.seeds.broken.<time>, the fresh list holds its pocket marked out, the tab's seed is gone`, () => {
    const { L, S } = logOut(f, { list: cut });
    assert.deepEqual(copies(L), [cut], 'byte for byte in the copy');
    assert.deepEqual(out1(L), [[POCKET, 'pocket', 1]]);
    assert.equal(S.has('arena.player.seed'), false); assert.equal(S.has('arena.player.seed.from'), false);
    assert.equal(L.has('arena.nwc'), false);
  });
  test(`#8262 ${f[0]}: a list that parses but is no array, a tab WITH a pocket logs out: the text is set aside, the fresh list holds its pocket marked out`, () => {
    for (const list of [noList, '7']) {
      const { L, S } = logOut(f, { list });
      assert.deepEqual(copies(L), [list]);
      assert.deepEqual(out1(L), [[POCKET, 'pocket', 1]]);
      assert.equal(S.has('arena.player.seed'), false); assert.equal(S.has('arena.player.seed.from'), false);
      assert.equal(L.has('arena.nwc'), false);
    }
  });
  test(`#8262 ${f[0]}: a list that cannot be parsed or is no array, a tab WITHOUT a pocket logs out: the text is set aside, the fresh list is []`, () => {
    for (const list of [cut, noList, '7']) {
      const { L, S } = logOut(f, { list, ...other });
      assert.deepEqual(copies(L), [list]);
      assert.equal(L.get('arena.seeds'), '[]');
      assert.equal(L.has('arena.nwc'), false); assert.equal(S.has('arena.player.seed'), false);
    }
  });
  test(`#8262 control ${f[0]}: the copy cannot be written or does not read back: the text stands under arena.seeds, the pocket tab keeps its seed`, () => {
    for (const list of [cut, noList]) for (const throws of ['aside', 'lost']) {
      const { L, S } = logOut(f, { list, throws });
      assert.equal(L.get('arena.seeds'), list, throws); assert.deepEqual(copies(L), []);
      assert.equal(S.get('arena.player.seed'), POCKET); assert.equal(S.get('arena.player.seed.from'), 'pocket');
      assert.equal(L.has('arena.nwc'), false);
      const plain = logOut(f, { list, throws, ...other });
      assert.equal(plain.L.get('arena.seeds'), list); assert.equal(plain.S.has('arena.player.seed'), false); assert.equal(plain.L.has('arena.nwc'), false);
    }
  });
  test(`#8262 control ${f[0]}: a damaged list and a fresh list that cannot be written: a tab WITHOUT a pocket is still logged out`, () => {
    const { L, S } = logOut(f, { list: cut, throws: 'set', ...other });
    assert.equal(L.get('arena.seeds'), cut);
    assert.equal(S.has('arena.player.seed'), false); assert.equal(L.has('arena.nwc'), false);
  });
  test(`#8262 ${f[0]}: a pocket logged out over a damaged list, the page loads again: the next player's new tab does not take it`, () => {
    for (const list of [cut, noList]) {
      const [L, T] = signedIn([]); L.setItem('arena.seeds', list); out(f, L, T);
      keeper(L, T).beat();   // the same tab's page loads again, and its first beat
      L.removeItem(HELD(POCKET));   // that tab is closed
      signsIn(L); L.setItem('arena.pocket.player', 'e'.repeat(64));   // another player signs in
      const b = storage(); keeper(L, b);
      assert.equal(b.getItem('arena.player.seed'), null, list);
      assert.deepEqual(JSON.parse(L.getItem('arena.seeds')).map((x) => [x.hex, x.out]), [[POCKET, 1]]);
    }
  });
  test(`#8262 control ${f[0]}: no list or an empty one, a pocket tab logs out: the fresh list holds its pocket, marked out`, () => {
    for (const list of [undefined, '', '[]']) {
      const { L, S } = logOut(f, { list });
      assert.deepEqual(JSON.parse(L.get('arena.seeds')).map((x) => [x.hex, x.from, x.out]), [[POCKET, 'pocket', 1]]);
      assert.equal(S.has('arena.player.seed'), false);
    }
  });
}
