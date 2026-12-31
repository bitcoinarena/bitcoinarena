// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4903 (the owner 2026-12-14 ~08:40Z, a phone, seat3's lobby at "0 sat"). Measured on the test machine in WebKit (iPhone 13) and Chrome: an account
// holding 3,300 sat, signed in at the login page from a fresh browser, read 0 sat for 90 s and after a reload - the hand-over's seed was kept as imported
// but never marked to recover (markSeedRecover), so its wallet was joined empty ("joining the federation with the player wallet") and only the lobby's
// federation was read. The registrar notes a sign-in that is not a new wallet; the page marks that seed before any wallet opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';
import { markSeedRecover, seedRecovers } from '../src/page-lock.js';

const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const SEED = 'cd'.repeat(32), SELF = 'ab'.repeat(32);

// the registrar, as verify-sw-handover-4708.test.js runs it
const RS = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8'))[1];
async function registrar(extra) {
  const session = new Map(), local = new Map();
  const el = { textContent: '', className: '', style: {}, appendChild: () => {} };
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => setTimeout(() => port.postMessage({ t: 'arena-sw-ready', files: 52, release: 'r', selfHash: m.selfHash }), 0) } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage && this.port1.onmessage({ data: d }) }; } }
  const hash = '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'arena-page-hashes/1\n', release: 'r', bundle: 'b', selfHash: SELF, seed: SEED,
    nodes: [{ node: 'ef'.repeat(32), endpoint: 'https://seat3.testnet.example.org' }], back: `${LOGIN}/login.html?net=testnet`, ...extra }));
  const win = {}; win.parent = win;
  vm.runInNewContext(RS, { ...BROWSER, window: win, document: { ...FROM_LOGIN, getElementById: () => el, createElement: () => ({ style: {} }) }, MessageChannel: MC, JSON, setTimeout,
    navigator: { serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } }, caches: { delete: async () => true },
    location: { hash, search: searchOf(hash), pathname: '/site/verify-sw.html', replace: () => {}, assign: () => {} }, history: { replaceState: () => {} },
    sessionStorage: { setItem: (k, v) => session.set(k, String(v)), getItem: (k) => session.get(k) ?? null, removeItem: (k) => session.delete(k) },
    localStorage: { setItem: (k, v) => local.set(k, String(v)), getItem: (k) => local.get(k) ?? null, removeItem: (k) => local.delete(k) }, decodeURIComponent, Array, String, URL });
  await new Promise((r) => setTimeout(r, 30));
  return { session, local };
}

test('kanban #4903: the registrar notes a sign-in to recover, never a wallet the login page just made', async () => {
  const signin = await registrar({});
  assert.equal(signin.session.get('arena.player.seed'), SEED);
  assert.equal(signin.session.get('arena.player.seed.recover'), '1', 'a sign-in: its wallet is recovered');
  const made = await registrar({ welcome: true });
  assert.equal(made.session.get('arena.player.seed.recover'), undefined, 'a new wallet: joined, as before (its welcome is asked)');
  assert.equal(made.local.get('arena.welcome.pending'), '1');
});

// the page's mark, run against the client's own markSeedRecover / seedRecovers
const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = html.indexOf('    function vault() {'), b = html.indexOf('    // AT LOAD (kanban #2274)', a);
const pageSrc = html.slice(a, b);
function page(session) {
  const local = new Map();
  const ls = { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) };
  const ss = { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)), removeItem: (k) => session.delete(k) };
  const window = { localStorage: ls, sessionStorage: ss };
  vm.runInNewContext(pageSrc, { window, sessionStorage: ss, ARENACLIENT: { markSeedRecover } });
  return { window, ls };
}

test('kanban #4903: the page marks a signed-in seed to recover before any wallet opens, once', () => {
  const session = new Map([['arena.player.seed', SEED], ['arena.player.seed.from', 'imported'], ['arena.player.seed.recover', '1']]);
  const p = page(session);
  assert.equal(typeof p.window.ARENA_MARK_SIGNED_IN, 'function', 'the page has the mark');
  assert.equal(seedRecovers(p.ls, fromHex(SEED)), false);
  assert.equal(p.window.ARENA_MARK_SIGNED_IN(), true);
  assert.equal(seedRecovers(p.ls, fromHex(SEED)), true, 'the wallet of this seed is recovered from the federation, not joined empty');
  assert.equal(session.has('arena.player.seed.recover'), false, 'noted once');
  p.ls.setItem('probe', ''); assert.equal(p.ls.getItem('arena.recover.' + SEED.slice(0, 16)), null, 'the mark is a hash of the seed, never the seed');
});

test('kanban #4903: a seed the page made, or a hand-over with no sign-in noted, is not marked', () => {
  for (const s of [[['arena.player.seed', SEED], ['arena.player.seed.from', 'minted'], ['arena.player.seed.recover', '1']],
    [['arena.player.seed', SEED], ['arena.player.seed.from', 'imported']]]) {
    const p = page(new Map(s));
    assert.equal(p.window.ARENA_MARK_SIGNED_IN(), false);
    assert.equal(seedRecovers(p.ls, fromHex(SEED)), false);
  }
});

test('kanban #4903: the mark runs before the early wallet open and before the balance is summed', () => {
  const early = html.slice(html.indexOf('window.ARENA_OPEN_WALLET_EARLY = function openWalletEarly'), html.indexOf('ARENACLIENT.openPlayerWallet({ federationId, invite: lobby.federation'));
  assert.match(early, /window\.ARENA_MARK_SIGNED_IN\(\)/);
  const sum = html.slice(html.indexOf('window.ARENA_SUM_BALANCES = () =>'), html.indexOf('ARENACLIENT.seedRecovers(vault(), seed)'));
  assert.match(sum, /window\.ARENA_MARK_SIGNED_IN\(\)/);
});

test('kanban #8110: a pocket seed the login page handed back is marked to recover like a signed-in one', () => {
  const session = new Map([['arena.player.seed', SEED], ['arena.player.seed.from', 'pocket'], ['arena.player.seed.recover', '1']]);
  const p = page(session);
  assert.equal(p.window.ARENA_MARK_SIGNED_IN(), true);
  assert.equal(seedRecovers(p.ls, fromHex(SEED)), true);
  assert.equal(session.has('arena.player.seed.recover'), false, 'noted once');
});

