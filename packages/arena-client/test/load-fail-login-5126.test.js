// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (owner playtest 2026-12-16 15:47Z, a tablet already signed in, a node's lobby after a page swap: "Could not start - This page's code
// did not load on this device. Reload the page; if it stays, open your login page again."): the guard still held the file list of an earlier sign-in,
// so the page's code was refused; the way back through the login page goes at most once in two minutes and only with a stored login-page address,
// and the error left no way on but typing the login page's address. The error now carries a button to the login page: the address this browser
// came from (arena.login.back), else the default login page (testnet on a testnet node).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

const loginUrlSrc = () => {
  const m = PAGE.match(/window\.ARENA_LOGIN_PAGE_URL = \(\) => \{[\s\S]*?\n    \};/);
  assert.ok(m, 'ARENA_LOGIN_PAGE_URL is defined');
  return m[0];
};
const run = ({ back = null, host = 'seat6.testnet.bitcoinarena.io', store = true } = {}) => {
  const win = { ARENA_BROWSER_STORE: store ? () => ({ getItem: (k) => (k === 'arena.login.back' ? back : null) }) : undefined };
  const ctx = { window: win, location: { hostname: host } };
  vm.runInNewContext(loginUrlSrc(), ctx);
  return win.ARENA_LOGIN_PAGE_URL();
};

test('#5126 the login page the error points to: the stored one, else the default', () => {
  assert.equal(run({ back: 'https://arena-verify.github.io/login.html?net=testnet&node=x' }), 'https://arena-verify.github.io/login.html?net=testnet&node=x');
  assert.equal(run({ back: null }), 'https://arena-verify.github.io/login.html?net=testnet', 'nothing stored, a testnet node');
  assert.equal(run({ back: null, host: 'seat1.bitcoinarena.io' }), 'https://arena-verify.github.io/login.html', 'nothing stored, not testnet');
  assert.equal(run({ back: 'javascript:alert(1)' }), 'https://arena-verify.github.io/login.html?net=testnet', 'only an https address is taken');
  assert.equal(run({ back: 'http://example.com/' }), 'https://arena-verify.github.io/login.html?net=testnet');
  assert.equal(run({ store: false }), 'https://arena-verify.github.io/login.html?net=testnet', 'no store');
});

test('#5126 "This page\'s code did not load" carries a button to the login page', () => {
  const i = PAGE.indexOf("fail('This page\\'s code did not load on this device.");
  assert.ok(i > 0);
  const after = PAGE.slice(i, i + 900);
  assert.match(after, /const open = document\.createElement\('a'\); open\.id = 'arena-open-login'; open\.className = 'arena-open-login'; open\.href = window\.ARENA_LOGIN_PAGE_URL\(\); open\.textContent = 'Open the login page'; err\.appendChild\(open\);/);
  assert.match(PAGE, /#err \.arena-open-login \{ display: block; width: max-content; margin: 14px auto 0; padding: 10px 18px; border-radius: 10px; background: #f7931a; color: #111; font-weight: 700; text-decoration: none; \}/);
});
