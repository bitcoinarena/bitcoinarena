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

function registrar(hash) {
  const session = new Map(), local = new Map(), moves = [], replaced = [], posted = [];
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
    crypto: globalThis.crypto, Uint8Array, decodeURIComponent, Array, String,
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
