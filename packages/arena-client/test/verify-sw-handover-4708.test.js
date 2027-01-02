// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (owner 2026-12-12): no visible frame - the login page checks the node's guard, then moves the top window to the node's registrar
// (https://<node>/site/verify-sw.html#arena-handover=...) with the signed list, the guard's sha256, the wallet's seed and the verified node
// addresses. The registrar sets up the guard, keeps the seed for the tab and the nodes for the lobby only once the guard said it serves the
// signed files under the sha256 the login page checked, drops the fragment at once, and moves on to the lobby through the guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(HTML)[1];
const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

function registrar({ hash, guardSays, search = searchOf(hash), referrer = FROM_LOGIN.referrer, framed = false, before = null, refuse = () => false, drop = () => false, sw = null, clock = setTimeout }) {
  const session = new Map(), local = new Map(), moves = [], replaced = [], posted = [];
  const el = { textContent: '', className: '', style: {}, links: [], appendChild: (a) => { el.links.push(a); } };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { posted.push(m); setTimeout(() => port.postMessage(guardSays(m)), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {};
  const ctx = {
    ...BROWSER, window: win, document: { referrer, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout: clock,
    navigator: { serviceWorker: sw || { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => true },
    location: { hash, search, hostname: 'seat6.testnet.example.org', pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: (u) => moves.push(u) },
    history: { replaceState: (a, b, u) => moves.push(['replaceState', u]) },
    sessionStorage: { setItem: (k, v) => session.set(k, v), getItem: (k) => session.get(k) ?? null },
    localStorage: { setItem: (k, v) => { if (refuse(k)) throw new Error('QuotaExceededError'); if (!drop(k)) local.set(k, v); }, getItem: (k) => local.get(k) ?? null, removeItem: (k) => local.delete(k) },
    decodeURIComponent, URL, Array, String,
  };
  if (before) for (const [k, v] of Object.entries(before)) local.set(k, v);
  win.parent = framed ? { postMessage() {} } : win; ctx.window = win;
  vm.runInNewContext(SCRIPT, ctx);
  return { session, local, moves, replaced, posted, el };
}
const SELF = 'ab'.repeat(32), SEED = 'cd'.repeat(32);
const handover = (o = {}) => '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF, seed: SEED,
  nodes: [{ node: 'ef'.repeat(32), endpoint: 'https://seat6.testnet.example.org' }, { endpoint: 'http://10.0.0.1:1' }], back: `${LOGIN}/login.html?net=testnet`, alt: { 'seat-host.tail0000aa.ts.net/guardian-6': 'testnet.bitcoinarena.io', 'x/y': 'bad host/', }, federation: 'fed11' + 'q'.repeat(40), ...o }));
// THE REGISTRAR'S END, not a fixed time (its sha256 and the guard's answer take longer on a busy machine): it moves on, or it stands with a link to tap.
// Then a moment more, so that anything it did after its end is seen too
const settle = async (r, ms = 40000) => { const until = Date.now() + ms;
  while (!r.replaced.length && !r.el.links.length) { assert.ok(Date.now() < until, `the registrar came to no end: ${r.el.textContent}`); await new Promise((res) => setTimeout(res, 5)); }
  await new Promise((res) => setTimeout(res, 20)); };

test('#4708 the registrar keeps the seed and the nodes only after the guard says it serves the signed files, then opens the lobby', async () => {
  const r = registrar({ hash: handover(), guardSays: (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash }) });
  assert.deepEqual(r.moves[0], ['replaceState', '/site/verify-sw.html'], 'the fragment (the seed) leaves the address at once');
  await settle(r);
  assert.equal(r.posted[0].selfHash, SELF);
  assert.equal(r.session.get('arena.player.seed'), SEED);
  assert.deepEqual(JSON.parse(r.local.get('arena.nodes.testnet.2')), [{ endpoint: 'https://seat6.testnet.example.org', node: 'ef'.repeat(32) }], 'https addresses only');
  assert.equal(JSON.parse(r.local.get('arena.seeds'))[0].hex, SEED);
  assert.deepEqual(r.replaced, ['./']);
  assert.equal(r.local.get('arena.wallet.invite'), 'fed11' + 'q'.repeat(40), 'kanban #4531: the wallet opens on the handed-over federation at once');
  assert.deepEqual(JSON.parse(r.local.get('arena.routes.alt')), { 'seat-host.tail0000aa.ts.net/guardian-6': 'testnet.bitcoinarena.io' }, 'the login page\'s routes, host names only');
});

test('#4708 another guard, or a refused one: nothing is kept, no move to the lobby', async () => {
  for (const says of [() => ({ t: 'arena-sw-ready', files: 52, selfHash: '00'.repeat(32) }), () => ({ t: 'arena-sw-refused', why: 'changed guard refused' })]) {
    const r = registrar({ hash: handover(), guardSays: says });
    // kanban #4531: the registrar retries a guard that is not this release's for ~4 s; kanban #5121b: then registers the guard afresh and asks ~4 s more
    await settle(r);
    assert.equal(r.session.size + r.local.size, 0);
    assert.deepEqual(r.replaced, []);
    assert.match(r.el.textContent, /^Stopped/);
  }
  const bad = registrar({ hash: handover({ seed: 'x' }), guardSays: () => ({ t: 'arena-sw-ready', selfHash: SELF }) });
  await settle(bad);
  assert.equal(bad.session.size, 0); assert.deepEqual(bad.posted, []);
});

test('#6131 the registrar keeps the mark of a wallet whose records could not all be read, and takes it away for any other handover', async () => {
  const ready = (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash });
  const id = '0123456789abcdef';
  const marked = registrar({ hash: handover({ unread: id }), guardSays: ready });
  await settle(marked);
  assert.equal(marked.local.get('arena.wallet.unread'), id);
  for (const unread of [undefined, 'x', 'A'.repeat(16), '0'.repeat(17), 1234567890123456, [id]]) {
    const r = registrar({ hash: handover(unread === undefined ? {} : { unread }), guardSays: ready, before: { 'arena.wallet.unread': id } });
    await settle(r);
    assert.deepEqual(r.replaced, ['./'], String(unread));
    assert.equal(r.local.has('arena.wallet.unread'), false, String(unread));
  }
});

test('#4708 the testnet login page moves to the node\'s registrar by default, the guard checked at /app/ and at /site/ first', () => {
  assert.match(VP, /get\('redirect'\) !== '0'/);
  // kanban #4894: each also signed by the node picked, under its path at the node
  // (kanban #5989: the four at once; the move waits for all of them)
  assert.match(VP, /\['verify-sw\.js', 'verify-sw\.html'\]\.flatMap\(\(path\) => \[`\/app\/\$\{c\.bundle\}\/\$\{path\}`, `\/site\/\$\{path\}`\]\.map\(\(at\) => step\(fileOk\(`\$\{base\}\$\{at\}`, path, at\)\)\)\)/);
  assert.match(VP, /if \(!\(await guardP\)\.every\(Boolean\)\) \{/);
  assert.match(VP, /toNode\(`\$\{base\}\/site\/verify-sw\.html\?h=\$\{h\}#arena-handover=\$\{made\}`\)/);
});

// kanban #4708 (measured on seat 6 at f928f432a, Chrome on a test machine): the handover reached /site/ under the guard and the app said "Open your login
// page" - it ran only framed. On a node's /site/ under its guard it runs as the page itself; anywhere else as a tab it still refuses.
test('#4708 the app runs as a tab on a node\'s /site/ under the guard, and only there', () => {
  const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  // the first script from its start: the login page's own addresses are named before the frame is asked for (kanban #5414), so the cut begins at the function
  const from = INDEX.lastIndexOf('(function () {', INDEX.indexOf('if (window.ARENA_FRAME) return;'));
  assert.ok(from > 0 && INDEX.indexOf('if (window.ARENA_FRAME) return;') - from < 2000, 'the first script is found');
  const code = INDEX.slice(from, INDEX.indexOf("if (top) { d.write(NOTICE", from)) + "if (top) { d.write(NOTICE + '<plaintext hidden>'); return; }";
  const run = (pathname, sw) => { const written = []; const win = {}; win.top = win; win.parent = win;
    vm.runInNewContext(code + '})();', { window: win, document: { write: (x) => written.push(x) }, location: { pathname }, URL,
      navigator: { serviceWorker: sw ? { controller: { scriptURL: 'https://seat6.example' + sw } } : undefined } });
    return written.join(''); };
  assert.equal(run('/site/', '/site/verify-sw.js'), '', 'runs');
  assert.match(run('/site/', null), /Open your login page/);
  assert.match(run('/index.html', '/site/verify-sw.js'), /Open your login page/);
  assert.match(run('/site/', '/other-sw.js'), /Open your login page/);
});

test('#4708 the app on /site/ takes the routes the login page handed over', () => {
  const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  // kanban #5121: through the page's one store door (join.test.js)
  assert.match(INDEX, /JSON\.parse\(window\.ARENA_BROWSER_STORE\(\)\.getItem\('arena\.routes\.alt'\) \|\| 'null'\)/);
  assert.match(VP, /const handover = \{ alt, \.\.\.\(store\.get\(`arena\.sync\.unread\.\$\{unreadId\}`\) \? \{ unread: unreadId \} : \{\}\), \.\.\.\(walletFed \? \{ federation: walletFed \} : \{\}\),[^}]*\}[^]*?list: c\.listText/);
});

// kanban #4708 (live on seat 6's /site/ 2026-12-12 10:2xZ): the hosted join found "no node of this round's committee proves its key at an
// address of its own" - the census names the seats only by tailnet paths. A member the login page verified at a public address is asked there.
test('#4708 the hosters are asked at the public address their key was verified at', () => {
  const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const at = INDEX.indexOf('const verifiedAddr = new Map();');
  const code = INDEX.slice(at, INDEX.indexOf('return C.handoffHosters(', at));
  const kept = { 'arena.nodes.testnet.2': JSON.stringify([{ node: 'AA'.repeat(32), endpoint: 'https://seat6.testnet.example.org' }, { node: 'bb'.repeat(32), endpoint: 'https://evil.example/path' }]) };
  const o = { committee: [{ node: 'aa'.repeat(32), endpoint: 'wss://seat-host.tail.ts.net/guardian-6' }, { node: 'bb'.repeat(32), endpoint: 'wss://seat-host.tail.ts.net/guardian-2' }, { node: 'cc'.repeat(32), endpoint: 'https://x.example' }] };
  const got = vm.runInNewContext(`(() => { ${code} return committeeAt; })()`, { o, Map, JSON, String, store: () => ({ getItem: (k) => kept[k] ?? null }) });
  assert.equal(JSON.stringify(got.map((c) => c.endpoint)), JSON.stringify(['https://seat6.testnet.example.org', 'wss://seat-host.tail.ts.net/guardian-2', 'https://x.example']));
});

// KANBAN #6937: the hand-over is taken only from the login page, as the page itself, and only the fragment that page made
const READY = (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash });
// one link to tap, to a fresh copy of the login page
const toLogin = (r, why) => { assert.equal(r.el.links.length, 1, why); assert.ok(r.el.links[0].href.startsWith(`${LOGIN}/login.html?net=testnet&at=`), `${why}: ${r.el.links[0].href}`); assert.match(r.el.links[0].href, /&at=\d+$/); };
test('#6937 the hand-over is taken only from the login page: anything else keeps nothing, starts no guard and asks to sign in', async () => {
  const hash = handover(), other = handover({ release: 'x' });
  for (const [why, o] of Object.entries({ 'another page': { referrer: 'https://login.example/' }, 'no page named': { referrer: '' }, 'a like name': { referrer: `${LOGIN}.login.example/` }, 'framed': { framed: true },
    'no sha256': { search: '' }, 'the sha256 of another fragment': { search: searchOf(other) }, 'this device, on a public node': { referrer: 'http://localhost:8000/' } })) {
    const r = registrar({ hash, guardSays: READY, ...o }); await settle(r);
    assert.deepEqual([r.session.size, r.local.size, r.posted.length, r.replaced.length], [0, 0, 0, 0], why);
    assert.match(r.el.textContent, /^Please sign in again on the login page\./, why); toLogin(r, why); assert.deepEqual(r.moves, [['replaceState', '/site/verify-sw.html']], `${why}: the fragment leaves the address`);
  }
  const ok = registrar({ hash, guardSays: READY }); await settle(ok); assert.equal(ok.session.get('arena.player.seed'), SEED); assert.deepEqual(ok.replaced, ['./']);
});
test('#6937 the addresses in a hand-over are kept only when they are the login page\'s own', async () => {
  const r = registrar({ hash: handover({ back: 'https://login.example/login.html', wallet: 'https://login.example/wallet.html', login: 'https://login.example/login.html' }), guardSays: READY }); await settle(r);
  assert.deepEqual(['arena.login.back', 'arena.wallet.frame', 'arena.wallet.login'].map((k) => r.local.get(k)), [undefined, undefined, undefined]); assert.equal(r.posted[0].back, '');
  const own = registrar({ hash: handover({ wallet: `${LOGIN}/wallet.html`, login: `${LOGIN}/login.html` }), guardSays: READY }); await settle(own);
  assert.equal(own.local.get('arena.wallet.frame'), `${LOGIN}/wallet.html`); assert.equal(own.local.get('arena.login.back'), `${LOGIN}/login.html?net=testnet`);
});
test('#6937 a log out is taken only from the login page, and goes back only there', async () => {
  const hash = '#arena-logout=' + encodeURIComponent(`${LOGIN}/login.html?logout=1`);
  const no = registrar({ hash, referrer: '' }); await settle(no); assert.match(no.el.textContent, /^Nothing was changed here/); toLogin(no, 'log out'); assert.equal(no.session.size, 0); assert.deepEqual(no.replaced, []);
  const yes = registrar({ hash }); await settle(yes); assert.equal(yes.el.textContent, 'Logged out on this node.'); assert.deepEqual(yes.replaced, [`${LOGIN}/login.html?logout=1`]);
  assert.deepEqual(registrar({ hash: '#arena-logout=' + encodeURIComponent('https://login.example/') }).replaced, []);
});
test('#6937 the login page names its origin on the way to a node and nowhere else; the three lists of its origins are one', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../src/verify-page.html'), /<meta name="referrer" content="no-referrer">/);
  assert.equal((VP.match(/strict-origin/g) || []).length, 1); assert.equal((VP.match(/toNode\(`/g) || []).length, 2); assert.doesNotMatch(VP, /location\.assign\(`\$\{base\}/);
  assert.ok(HTML.includes(`const LOGINS = ['${LOGIN}'];`)); assert.ok(read('../../../src/arena-ui/verify-sw.js').includes(`u.origin!=='${LOGIN}'`));
});

// kanban #8262: the kept list is the only place a pocket's key stands; a list that cannot be read is set aside unchanged, never written over
const POCKETS = `[{"hex":"${'a1'.repeat(32)}","from":"pocket"},{"hex":"${'b2'.repeat(32)}","from":"pocket"}`;
const DAMAGED = [POCKETS, `{"0":"${'a1'.repeat(32)}","1":"${'b2'.repeat(32)}"}`];   // does not parse; parses to no array
const ready = (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash });
const asideIn = (local) => [...local.keys()].filter((k) => k.startsWith('arena.seeds.broken.'));

test('#8262 a list that does not parse, holding two pockets: after the hand-over the damaged text stands unchanged under arena.seeds.broken.<time>, and the fresh list holds the new entry', async () => {
  for (const damaged of DAMAGED) {
    const from = Date.now();
    const r = registrar({ hash: handover(), guardSays: ready, before: { 'arena.seeds': damaged } });
    await settle(r);
    const aside = asideIn(r.local);
    assert.equal(aside.length, 1, 'no copy of the damaged list');
    const at = Number(aside[0].slice('arena.seeds.broken.'.length));
    assert.ok(at >= from && at <= Date.now(), `not a time in ms: ${aside[0]}`);
    assert.equal(r.local.get(aside[0]), damaged);
    assert.deepEqual(JSON.parse(r.local.get('arena.seeds')), [{ hex: SEED, from: 'imported' }]);
    assert.deepEqual(r.replaced, ['./']);
  }
});

test('#8262 the copy cannot be written: the damaged text is still under arena.seeds, byte for byte; the sign-in went on', async () => {
  const broken = (k) => k.startsWith('arena.seeds.broken.');
  for (const damaged of DAMAGED) for (const fails of [{ refuse: broken }, { drop: broken }]) {   // the store throws; it keeps nothing, so the read back differs
    const r = registrar({ hash: handover(), guardSays: ready, before: { 'arena.seeds': damaged }, ...fails });
    await settle(r);
    assert.equal(r.local.get('arena.seeds'), damaged, 'the damaged list was written over');
    assert.equal(r.session.get('arena.player.seed'), SEED);
    assert.deepEqual(r.replaced, ['./']);
    assert.equal(r.local.get('arena.wallet.invite'), 'fed11' + 'q'.repeat(40), 'the rest of the hand-over was not kept');
  }
});

test('#8262 control: a good list gets the entry as before and no copy is made', async () => {
  const kept = [{ hex: 'a1'.repeat(32), from: 'pocket' }];
  const r = registrar({ hash: handover(), guardSays: ready, before: { 'arena.seeds': JSON.stringify(kept) } });
  await settle(r);
  assert.equal(r.local.get('arena.seeds'), JSON.stringify([...kept, { hex: SEED, from: 'imported' }]));
  assert.deepEqual(asideIn(r.local), []);
});

// kanban #8371: `navigator.serviceWorker.ready` IS ONE PROMISE PER PAGE (the standard, and every browser): answered once, it hands out that registration for ever, also after the browser
// deleted it (Safari's cleaning of a site nobody tapped) or the page unregistered it. The stand-in above answers with a living guard always, this one does not.
// `guards`: what each registered guard answers, in turn. `clear`: when the browser deletes the first one: 'before' ready - its register() is dropped without an answer - or 'after' it.
// `silent`: update() of the deleted one is never answered (Safari)
// `late`: the first register() answers only once the second guard is active, with a registration that is gone
// `slow`: the ms (of the fast clock) a guard installs; `never`: the second one never gets active; `stays`: an unregistered guard stays active as long as the page is open (the standard: it is in use)
function oneReady({ guards, clear = null, slow = 0, never = false, stays = false, dead = false, late = false, silent = false }) {
  const made = []; let answer, first; const ready = new Promise((res) => { answer = res; });
  const gone = (r) => { r.active = null; r.gone = true; };
  const register = () => {
    const says = guards[made.length], r = { active: null, installing: {}, waiting: null, asked: 0, unregister: async () => { r.gone = true; if (!stays) r.active = null; return true; } }; made.push(r);
    if (dead || (clear === 'before' && made.length === 1)) return new Promise(() => {});
    if (late && made.length === 1) return new Promise((res) => { first = () => res(r); });
    r.update = async () => { if (clear === 'after' && r === made[0]) { gone(r); r.installing = r.waiting = null; if (silent) return new Promise(() => {}); throw new Error('newestWorker is null'); } };
    if (!(never && made.length > 1)) setTimeout(() => { if (r.gone) return; if (first) first(); r.installing = null; r.active = { postMessage: (m, [port]) => { r.asked++; setTimeout(() => port.postMessage(says(m)), 0); } }; answer(r); }, slow);
    return Promise.resolve(r);
  };
  return { sw: { register, get ready() { return ready; }, getRegistrations: async () => made.filter((r) => !r.gone) }, made };
}
const fast = (f, ms) => setTimeout(f, ms / 40), takes = (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash }), refuses = () => ({ t: 'arena-sw-refused', why: 'an older guard' });
for (const [name, o] of Object.entries({
  'deleted before ready: its register() is never answered': { guards: [takes, takes], clear: 'before' },
  'deleted after ready, before it took the list': { guards: [takes, takes], clear: 'after' },
  'the first guard refuses the list and is unregistered': { guards: [refuses, takes] },
  'the first guard refuses, is unregistered and stays active while the page uses it': { guards: [refuses, takes], stays: true },
  'deleted after ready, and each guard needs 6 s to become active': { guards: [takes, takes], clear: 'after', slow: 6000 / 40 },
  'the first register() answers only while the second guard is asked for': { guards: [takes, takes], late: true },
})) test(`#8371 the second try opens the lobby: ${name}`, async () => {
  const c = oneReady(o), r = registrar({ hash: handover(), guardSays: takes, sw: c.sw, clock: fast });
  await settle(r);
  assert.equal(c.made.length, 2, 'the guard was registered a second time');
  assert.deepEqual(r.replaced, ['./'], r.el.textContent);
  assert.equal(c.made[1].asked, 1, 'the new guard was asked, and only once');
  assert.equal(r.session.get('arena.player.seed'), SEED);
});
test('#8371 the guard is deleted and its update() is never answered: the second try begins when the guard is seen gone, not when a limit runs out', async () => {
  const c = oneReady({ guards: [takes, takes], clear: 'after', silent: true });
  const r = registrar({ hash: handover(), guardSays: takes, sw: c.sw, clock: (f, ms) => (ms >= 5000 ? null : fast(f, ms)) });   // no limit of 5 s or more ever ends
  await settle(r, 5000);
  assert.deepEqual(r.replaced, ['./'], r.el.textContent); assert.equal(c.made.length, 2); assert.equal(c.made[1].asked, 1);
});
test('#8371 no guard of the two serves: it stops, keeps nothing, and the words name the step that ran out, of both tries', async () => {
  for (const [o, words] of [
    [{ guards: [refuses, takes], never: true }, /\(no active guard within 10 s; first: an older guard\)/],
    [{ guards: [takes, refuses], clear: 'after' }, /\(an older guard; first: the guard did not become ready\)/],
    [{ guards: [], dead: true }, /\(no registration within 10 s; first: no registration within 10 s\)/],
  ]) {
    const r = registrar({ hash: handover(), guardSays: takes, sw: oneReady(o).sw, clock: fast });
    await settle(r);
    assert.match(r.el.textContent, /^Stopped/); assert.match(r.el.textContent, words);
    assert.equal(r.session.size + r.local.size, 0); assert.deepEqual(r.replaced, []);
  }
});
