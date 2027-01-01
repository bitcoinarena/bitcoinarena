// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { localHostName } from '../src/node-discovery.js';

// kanban #8601: Safari drops sessionStorage at a quit and brings the tab back - with no seed the tab goes back to its login page, not to an empty wallet.
// The page's own script text (ARENA_RELOGIN and the start screen) on a stand-in DOM.
const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => {
  const a = page.indexOf(from), b = page.indexOf(to, a);
  assert.ok(a > 0 && b > a, `the page has ${from}`);
  return page.slice(a, b);
};
const relogin = cut('window.ARENA_LOGIN_PAGE_URL = () => {', '// A NEW PAGE NEVER TAKES A PLAYER OUT OF A GAME');
const screen = cut("(function () {\n      const $ = (id) => document.getElementById(id);\n      const box = $('arena-wallet-start');", '\n  </script>');

const LOGIN = 'https://login.example/verify.html';
const store = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

// one load of the page in a tab: `tab` is what sessionStorage holds, `kept` what the browser's storage holds
function load({ tab = {}, kept = {}, host = 'node.example', protocol = 'https:', pathname = '/site/', toLogin = null, frame = null } = {}) {
  const session = store(tab), went = [], out = { opened: null };
  const location = { hostname: host, protocol, pathname, search: '', replace: (u) => went.push(u) };
  const box = { style: {}, querySelector: () => null };
  const document = { body: { children: [box] }, getElementById: () => box };
  const L = store(kept);
  const window = {
    ARENA_NO_SEED_AT_START: !session.getItem('arena.player.seed'), ARENA_BROWSER_STORE: () => L, ARENA_TRACK: () => {},
    ARENA_TO_LOGIN: toLogin && ((why) => toLogin.push(why)), ARENA_FRAME: frame,
    ArenaWalletStart: { open: (_, props) => { out.opened = props; } },
  };
  new Function('window', 'document', 'location', 'sessionStorage', 'ARENACLIENT', 'setTimeout', 'console', `${relogin}\n${screen}`)(
    window, document, location, session, { localHostName }, () => {}, { warn: () => {} });
  return { went, window, session, shown: box.style.display === 'flex', props: out.opened };
}
const back = { 'arena.login.back': LOGIN };

test('#8601 no seed and a way back: the tab goes to the login page, no start screen, nothing mints', () => {
  const r = load({ kept: back });
  assert.deepEqual(r.went, [LOGIN]);
  assert.equal(r.shown, false, 'no start screen');
  assert.equal(r.props, null);
  assert.deepEqual({ shown: r.window.ARENA_WALLET_SCREEN.shown, done: !!r.window.ARENA_WALLET_SCREEN.done }, { shown: true, done: false });
});

test('#8601 back again within two minutes: the screen shows, with the link to the login page', () => {
  const r = load({ kept: back, tab: { 'arena.relogin.at': String(Date.now() - 5000) } });
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, true);
  assert.equal(r.props.loginPage, LOGIN);
});

test('#8601 no way back: the screen shows with the link to the default login page', () => {
  const r = load();
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, true);
  assert.equal(r.props.loginPage, 'https://arena-verify.github.io/login.html');
});

test('#8601 this device as the node and the framed app: the screen without the link', () => {
  for (const o of [{ host: 'localhost', protocol: 'http:' }, { host: '127.0.0.1' }, { frame: {} }]) {
    const r = load(o);
    assert.equal(r.shown, true, JSON.stringify(o));
    assert.equal(r.props.loginPage, '', JSON.stringify(o));
  }
});

test('#8601 the framed app never leaves for the login page', () => {
  const r = load({ kept: back, frame: {} });
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, true);
});

test('#8601 in the login page\'s frame its own line, as before', () => {
  const asked = [];
  const r = load({ kept: back, toLogin: asked });
  assert.deepEqual(asked, ['again']);
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, false);
});

test('#8601 a tab that holds its seed stays', () => {
  const r = load({ kept: back, tab: { 'arena.player.seed': 'ab'.repeat(32) } });
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, false);
});

// a deleted account, and a round's confirmation window that gave its phrase back, reload without a seed on purpose: no way back for them
test('#8601 a tab that gave its wallet up on purpose shows the screen, as before', () => {
  const r = load({ kept: back, tab: { 'arena.wallet.fresh': '1' } });
  assert.deepEqual(r.went, []);
  assert.equal(r.shown, true);
});
