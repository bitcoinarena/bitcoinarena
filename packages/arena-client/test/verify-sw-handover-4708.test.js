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

const HTML = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(HTML)[1];
const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

function registrar({ hash, guardSays }) {
  const session = new Map(), local = new Map(), moves = [], replaced = [], posted = [];
  const el = { textContent: '', className: '', style: {}, appendChild: () => {} };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { posted.push(m); setTimeout(() => port.postMessage(guardSays(m)), 0); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const win = {};
  const ctx = {
    window: win, document: { getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => true },
    location: { hash, pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u), assign: (u) => moves.push(u) },
    history: { replaceState: (a, b, u) => moves.push(['replaceState', u]) },
    sessionStorage: { setItem: (k, v) => session.set(k, v), getItem: (k) => session.get(k) ?? null },
    localStorage: { setItem: (k, v) => local.set(k, v), getItem: (k) => local.get(k) ?? null },
    decodeURIComponent, Array, String,
  };
  win.parent = win; ctx.window = win;
  vm.runInNewContext(SCRIPT, ctx);
  return { session, local, moves, replaced, posted, el };
}
const SELF = 'ab'.repeat(32), SEED = 'cd'.repeat(32);
const handover = (o = {}) => '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF, seed: SEED,
  nodes: [{ node: 'ef'.repeat(32), endpoint: 'https://seat6.testnet.example.org' }, { endpoint: 'http://10.0.0.1:1' }], back: 'https://login.example/login.html?net=testnet', alt: { 'seat-host.tail0000aa.ts.net/guardian-6': 'testnet.bitcoinarena.io', 'x/y': 'bad host/', }, federation: 'fed11' + 'q'.repeat(40), ...o }));
const settle = () => new Promise((r) => setTimeout(r, 20));

test('#4708 the registrar keeps the seed and the nodes only after the guard says it serves the signed files, then opens the lobby', async () => {
  const r = registrar({ hash: handover(), guardSays: (m) => ({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash }) });
  assert.deepEqual(r.moves[0], ['replaceState', '/site/verify-sw.html'], 'the fragment (the seed) leaves the address at once');
  await settle();
  assert.equal(r.posted[0].selfHash, SELF);
  assert.equal(r.session.get('arena.player.seed'), SEED);
  assert.deepEqual(JSON.parse(r.local.get('arena.nodes.testnet')), [{ endpoint: 'https://seat6.testnet.example.org', node: 'ef'.repeat(32) }], 'https addresses only');
  assert.equal(JSON.parse(r.local.get('arena.seeds'))[0].hex, SEED);
  assert.deepEqual(r.replaced, ['./']);
  assert.equal(r.local.get('arena.wallet.invite'), 'fed11' + 'q'.repeat(40), 'kanban #4531: the wallet opens on the handed-over federation at once');
  assert.deepEqual(JSON.parse(r.local.get('arena.routes.alt')), { 'seat-host.tail0000aa.ts.net/guardian-6': 'testnet.bitcoinarena.io' }, 'the login page\'s routes, host names only');
});

test('#4708 another guard, or a refused one: nothing is kept, no move to the lobby', async () => {
  for (const says of [() => ({ t: 'arena-sw-ready', files: 52, selfHash: '00'.repeat(32) }), () => ({ t: 'arena-sw-refused', why: 'changed guard refused' })]) {
    const r = registrar({ hash: handover(), guardSays: says });
    // kanban #4531: the registrar retries a guard that is not this release's for ~4 s; kanban #5121b: then registers the guard afresh and asks ~4 s more
    await new Promise((res) => setTimeout(res, 9500));
    assert.equal(r.session.size + r.local.size, 0);
    assert.deepEqual(r.replaced, []);
    assert.match(r.el.textContent, /^Stopped/);
  }
  const bad = registrar({ hash: handover({ seed: 'x' }), guardSays: () => ({ t: 'arena-sw-ready', selfHash: SELF }) });
  await settle();
  assert.equal(bad.session.size, 0); assert.deepEqual(bad.posted, []);
});

test('#4708 the testnet login page moves to the node\'s registrar by default, the guard checked at /app/ and at /site/ first', () => {
  assert.match(VP, /get\('redirect'\) !== '0'/);
  // kanban #4894: each also signed by the node picked, under its path at the node
  assert.match(VP, /fileOk\(`\$\{base\}\/app\/\$\{c\.bundle\}\/\$\{path\}`, path, `\/app\/\$\{c\.bundle\}\/\$\{path\}`\)\) \|\| !\(await fileOk\(`\$\{base\}\/site\/\$\{path\}`, path, `\/site\/\$\{path\}`\)\)/);
  assert.match(VP, /location\.assign\(`\$\{base\}\/site\/verify-sw\.html#arena-handover=\$\{encodeURIComponent\(JSON\.stringify\(handover\)\)\}`\)/);
});

// kanban #4708 (measured on seat 6 at f928f432a, Chrome on a test machine): the handover reached /site/ under the guard and the app said "Open your login
// page" - it ran only framed. On a node's /site/ under its guard it runs as the page itself; anywhere else as a tab it still refuses.
test('#4708 the app runs as a tab on a node\'s /site/ under the guard, and only there', () => {
  const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = INDEX.indexOf('(function () {\n    if (window.ARENA_FRAME) return;');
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
  assert.match(VP, /const handover = \{ alt, \.\.\.\(federation \? \{ federation \} : \{\}\),[^}]*\}[^]*?list: c\.listText/);
});

// kanban #4708 (live on seat 6's /site/ 2026-12-12 10:2xZ): the hosted join found "no node of this round's committee proves its key at an
// address of its own" - the census names the seats only by tailnet paths. A member the login page verified at a public address is asked there.
test('#4708 the hosters are asked at the public address their key was verified at', () => {
  const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const at = INDEX.indexOf('const verifiedAddr = new Map();');
  const code = INDEX.slice(at, INDEX.indexOf('const hosters = ', at));
  const kept = { 'arena.nodes.testnet': JSON.stringify([{ node: 'AA'.repeat(32), endpoint: 'https://seat6.testnet.example.org' }, { node: 'bb'.repeat(32), endpoint: 'https://evil.example/path' }]) };
  const o = { committee: [{ node: 'aa'.repeat(32), endpoint: 'wss://seat-host.tail.ts.net/guardian-6' }, { node: 'bb'.repeat(32), endpoint: 'wss://seat-host.tail.ts.net/guardian-2' }, { node: 'cc'.repeat(32), endpoint: 'https://x.example' }] };
  const got = vm.runInNewContext(`(() => { ${code} return committeeAt; })()`, { o, Map, JSON, String, store: () => ({ getItem: (k) => kept[k] ?? null }) });
  assert.equal(JSON.stringify(got.map((c) => c.endpoint)), JSON.stringify(['https://seat6.testnet.example.org', 'wss://seat-host.tail.ts.net/guardian-2', 'https://x.example']));
});
