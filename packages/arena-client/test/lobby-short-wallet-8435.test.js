// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOBBY'S OWN "CREATE A NEW WALLET" MAKES 12 WORDS (kanban #8435): the page's create and its words dialog, run as the page holds them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as B from '../src/bip39.js';
import { tabSeed } from '../src/join.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const html = readFileSync(PAGE, 'utf8');
const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b); };
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
const CREATE = cut('      const create = () => { if (window.ARENA_TO_LOGIN)', '      // NOSTR: its bundle only now');
const SHOW = cut('    const showPhrase = () => {', '    window.ARENA_SHOW_SEED = showPhrase;');
const SECRETS = cut('    const secrets = () => {', '    const clean = (t, hide) => {');

function lobby(L, T, keeps = true) {
  const shown = [], ARENACLIENT = { ...B, tabSeed, toHex, fromHex };
  const window = { sessionStorage: T, ARENA_TRACK: () => {}, ARENA_BROWSER_STORE: () => L, ARENA_WALLET_SCREEN: {},
    ARENA_SEED_KEEPER: { beat: () => { if (!keeps) return; const l = JSON.parse(L.getItem('arena.seeds') || '[]'); const hex = T.getItem('arena.player.seed'); if (!l.some((x) => x.hex === hex)) { l.push({ hex, from: 'minted', at: 1 }); L.setItem('arena.seeds', JSON.stringify(l)); } } },
    ArenaSeed: { open: (_h, p) => shown.push(p), close: () => {} } };
  const seedModal = { querySelector: () => ({}), append: () => {}, style: {} };
  const walletSeed = () => tabSeed({ storage: T, random: () => null });
  window.ARENACLIENT = ARENACLIENT;
  const f = pageFunction(PAGE, ['window', 'sessionStorage', 'ARENACLIENT', 'browserStore', 'walletSeed', 'seedModal', 'backupStore', 'randomIndex', 'paintMoney', 'done', 'document', 'setTimeout', 'location'],
    [SECRETS, SHOW, CREATE], 'return { create, showPhrase, secrets };')(window, T, ARENACLIENT, () => L, walletSeed, seedModal, () => L, () => 0, () => {}, () => {}, { createElement: () => ({}) }, () => {}, {});
  return { ...f, shown };
}

test('#8435: a wallet made in the lobby shows 12 words that open it, again after a reload, and they never reach a log', () => {
  const L = store(), T = store(), a = lobby(L, T);
  assert.equal(a.create().ok, true);
  a.showPhrase();
  const words = a.shown[0].words;
  assert.equal(words.length, 12);
  assert.equal(toHex(B.seedFromPhrase(words.join(' ')).seed), T.getItem('arena.player.seed'), 'the 12 words open this very wallet');
  const later = lobby(L, T); later.showPhrase();
  assert.deepEqual(later.shown[0].words, words, 'the same words after a reload');
  assert.ok(a.secrets().includes(words.join(' ')), 'the 12 words are cut out of a log');
  assert.equal(JSON.parse(L.getItem('arena.seeds')).length, 1);
});

test('#8435: no row kept, an older wallet, a strange row: the words shown always open the wallet', () => {
  const L = store(), T = store(), a = lobby(L, T, false);
  assert.equal(a.create().ok, true); a.showPhrase();
  assert.equal(a.shown[0].words.length, 12, 'in the same visit the 12 words are known');
  const b = lobby(L, T); b.showPhrase();
  assert.equal(b.shown[0].words.length, 24);
  assert.equal(toHex(B.seedFromPhrase(b.shown[0].words.join(' ')).seed), T.getItem('arena.player.seed'));
  L.setItem('arena.seeds', JSON.stringify([{ hex: T.getItem('arena.player.seed'), entropy: '00'.repeat(16) }]));
  const c = lobby(L, T); c.showPhrase();
  assert.equal(c.shown[0].words.length, 24, 'bytes of another wallet are never shown as this one\'s words');
});

test('#8435: a tab with a pocket whose wallet frame is not running shows no words of the session seed', () => {
  const L = store(), T = store(); T.setItem('arena.player.seed', 'ab'.repeat(32)); T.setItem('arena.player.seed.from', 'pocket');
  L.setItem('arena.seeds', JSON.stringify([{ hex: 'ab'.repeat(32), from: 'pocket', at: 1 }]));
  const a = lobby(L, T); try { a.showPhrase(); } catch { /* the alert has no dialog here */ }
  assert.equal(a.shown.length, 0);
});
