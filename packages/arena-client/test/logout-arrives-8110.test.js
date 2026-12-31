// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8110: a log out from the lobby forgets every login the login page's origin keeps, and the word "logout" leaves the address
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { logoutArrives } from '../src/logout-arrives.js';
import { forgetLogin } from '../src/remember-login.js';

// made-up stores and a made-up address: `asked` holds each delete in order, replaceState changes the address as a browser does
const made = (search, hash = '') => {
  const asked = [], put = [];
  const location = { origin: 'https://login.example', pathname: '/verify.html', search, hash };
  const history = { state: { arenaStage: 1 }, replaceState(state, _t, url) { put.push({ state, url }); const u = new URL(url, location.origin); location.pathname = u.pathname; location.search = u.search; location.hash = u.hash; } };
  const store = (name, del = async () => {}) => ({ del: async (id) => { asked.push(`${name}:${id}`); await del(); } });
  const address = () => `${location.search}${location.hash}`;
  return { asked, put, location, history, store, address };
};
const arrive = (m, kvs) => logoutArrives({ search: m.location.search, kvs, forget: forgetLogin, history: m.history, location: m.location });

test('#8110 a log out forgets both stores and takes only the word logout out of the address', async () => {
  const m = made('?net=testnet&logout=1&choose=1&node=https%3A%2F%2Fa.example', '#x=%20y'), a = m.store('remembered'), b = m.store('wallet');
  assert.equal(await arrive(m, [() => a, () => b]), true);
  assert.deepEqual(m.asked.sort(), ['remembered:remembered', 'wallet:remembered']);
  assert.deepEqual(m.put, [{ state: { arenaStage: 1 }, url: '/verify.html?net=testnet&choose=1&node=https%3A%2F%2Fa.example#x=%20y' }]);
  const n = made('?logout=1'); await arrive(n, [() => n.store('remembered')]);
  assert.equal(n.put[0].url, '/verify.html');
});

test('#8110 a store that cannot be opened or emptied does not stop the other, and the address is still cleaned', async () => {
  for (const bad of ['throwing delete', 'throwing open', 'no store']) {
    const m = made('?net=testnet&logout=1'), good = m.store('good'), thrower = m.store('wallet', async () => { throw new Error('delete refused'); });
    const badOpen = bad === 'throwing delete' ? () => thrower : bad === 'throwing open' ? () => { throw new Error('SecurityError'); } : () => null;
    for (const kvs of [[() => good, badOpen], [badOpen, () => good]]) {
      m.asked.length = 0; m.location.search = '?net=testnet&logout=1';
      assert.equal(await arrive(m, kvs), true, bad);
      assert.ok(m.asked.includes('good:remembered'), bad);
      assert.equal(m.address(), '?net=testnet', bad);
    }
  }
});

test('#8110 the word stays in the address until every store has answered', async () => {
  for (const which of ['remembered', 'wallet']) {
    let answer; const held = new Promise((ok) => { answer = ok; });
    const m = made('?net=testnet&logout=1'), slow = m.store(which, () => held), other = m.store('other');
    const done = arrive(m, which === 'remembered' ? [() => slow, () => other] : [() => other, () => slow]);
    await new Promise((ok) => setImmediate(ok));
    assert.equal(m.asked.length, 2, which);
    assert.equal(m.address(), '?net=testnet&logout=1', which);
    assert.equal(m.put.length, 0, which);
    answer(); await done;
    assert.equal(m.address(), '?net=testnet', which);
  }
});

test('#8110 without logout=1 no store is opened and the address is not touched', async () => {
  for (const search of ['', '?net=testnet', '?logout=0', '?logout=true', '?logout=', '?xlogout=1', '?a=logout%3D1']) {
    const m = made(search); let opened = 0;
    assert.equal(await arrive(m, [() => { opened++; return m.store('remembered'); }, () => { opened++; return m.store('wallet'); }]), false, search);
    assert.equal(opened, 0, search); assert.deepEqual(m.asked, [], search); assert.deepEqual(m.put, [], search);
  }
});

test('#8110 a replaceState that throws leaves the address, and the logins are forgotten all the same', async () => {
  const m = made('?logout=1'), a = m.store('remembered');
  m.history.replaceState = () => { throw new Error('SecurityError'); };
  assert.equal(await arrive(m, [() => a]), true);
  assert.deepEqual(m.asked, ['remembered:remembered']);
  assert.equal(m.address(), '?logout=1');
});

// the page's own lines, from the log-out word to the remembered login, run with made-up stores
const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const LINES = VP.slice(VP.indexOf('  const loggingOut = '), VP.indexOf('\n', VP.indexOf('  const rememberedP = ')));
const page = async (search, { blocked = false } = {}) => {
  const m = made(search), recalled = [];
  const rememberKv = blocked ? null : m.store('remembered');
  const idbKv = ({ db }) => m.store(db);
  const recallLogin = async (kv) => { recalled.push(kv); return { seed: 'kept' }; };
  const run = new Function('location', 'history', 'rememberKv', 'idbKv', 'forgetLogin', 'recallLogin', 'logoutArrives', `${LINES}\nreturn rememberedP;`);
  const got = await run(m.location, m.history, rememberKv, idbKv, forgetLogin, recallLogin, logoutArrives);
  return { got, asked: m.asked.sort(), address: m.address(), recalled, rememberKv };
};

test('#8110 the login page after a log out: the wallet page\'s login is forgotten too and the address holds no logout', async () => {
  const r = await page('?net=testnet&logout=1');
  assert.deepEqual({ wallet: r.asked.includes('arena-wallet-frame:remembered'), address: r.address }, { wallet: true, address: '?net=testnet' });
  assert.deepEqual(r.asked, ['arena-wallet-frame:remembered', 'remembered:remembered']);
  assert.equal(r.got, null); assert.deepEqual(r.recalled, []);
});

test('#8110 the login page with the remembered login\'s storage blocked still forgets the wallet page\'s on a log out', async () => {
  const r = await page('?logout=1', { blocked: true });
  assert.deepEqual(r.asked, ['arena-wallet-frame:remembered']); assert.equal(r.got, null); assert.equal(r.address, '');
});

test('#8110 the login page without a log out recalls the remembered login and forgets nothing', async () => {
  const r = await page('?net=testnet');
  assert.deepEqual(r.got, { seed: 'kept' }); assert.deepEqual(r.recalled, [r.rememberKv]); assert.deepEqual(r.asked, []); assert.equal(r.address, '?net=testnet');
  const b = await page('?net=testnet', { blocked: true });
  assert.equal(b.got, null); assert.deepEqual(b.recalled, []); assert.deepEqual(b.asked, []);
});
