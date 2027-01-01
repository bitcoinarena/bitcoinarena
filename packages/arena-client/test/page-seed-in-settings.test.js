// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEED CHECK IS IN SETTINGS, NOT IN THE FIRST RUN (2026-10-11: "The wallet should be deterministic, so
// showing the seed and forcing a check interrupts the flow. Put the seed display and the mandatory check in settings, as a
// backup."). On the page's own code: Create on the start screen makes the wallet and shows its words at once (#1033); Settings
// keeps the 24 words and their check, and the lobby's backup line leads there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newShortWallet, wordsFor, phraseFromSeed } from '../src/bip39.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const SEED = readFileSync(new URL('../../arena-web/src/arena/SeedModal.jsx', import.meta.url), 'utf8');
const slice = (from, to) => { const a = HTML.indexOf(from); assert.ok(a > 0, from.slice(0, 50)); return HTML.slice(a, HTML.indexOf(to, a) + to.length); };

test('Create makes the wallet and shows its words at once (kanban #1033)', async () => {
  // the page's create rule (the wallet screen's panes are React's, kanban #564: arena-web WalletStart)
  const CREATE = slice("      const create = () => {", '\n      };\n');
  const els = {}; const clicked = [];
  const $ = (id) => (els[id] = els[id] || { id, style: {}, click: () => clicked.push(id) });
  const box = $('arena-wallet-start'); box.style.display = 'flex';
  const window = { ARENA_WALLET_SCREEN: { shown: true }, sessionStorage: {}, ARENA_SEED_KEEPER: { beat: () => clicked.push('beat') }, ARENA_TRACK: () => {}, ARENA_SHOW_SEED: () => clicked.push('words') };
  let minted = 0;
  const ARENACLIENT = { newShortWallet, wordsFor, toHex: (u) => Buffer.from(u).toString('hex'), tabSeed: ({ random }) => { minted++; return random(32); } };
  const done = () => { box.style.display = 'none'; window.ARENA_WALLET_SCREEN.done = true; };
  const create = pageFunction(PAGE, ['$', 'window', 'ARENACLIENT', 'crypto', 'done'], CREATE, 'return create;')($, window, ARENACLIENT, { getRandomValues: (a) => a }, done);
  assert.deepEqual(create(), { ok: true });
  assert.equal(minted, 1, 'the wallet is made');
  assert.equal(box.style.display, 'none', 'the start screen is done');
  await new Promise((go) => setTimeout(go, 5));
  assert.deepEqual(clicked, ['beat', 'words'], 'and the words are shown');
  assert.match(readFileSync(new URL('../../arena-web/src/arena/WalletStart.jsx', import.meta.url), 'utf8'), /Create a new wallet<small>Ready at once - write its words down when they show<\/small>/);
  assert.match(HTML, /window\.ArenaWalletStart\.open\(box, \{\n\s+create,/);
});

test('Settings keeps the 24 words and their check; the lobby\'s backup line leads there', () => {
  assert.match(readFileSync(new URL('../../arena-web/src/arena/SettingsCards.jsx', import.meta.url), 'utf8'), /<button id="arena-phrase-show" type="button" className="primary" onClick=\{\(\) => this\.props\.onShow\(\)\}>Show seed phrase<\/button>/);
  assert.match(HTML, /backup: backupLine, onShow: showPhrase,/);
  // the words and their check are the React modal's (kanban #564, arena-web SeedModal), opened by the Settings button
  assert.match(HTML, /window\.ArenaSeed\.open\(host, \{ words: made\.ok \? made\.words : \[\]/);
  assert.match(SEED, /onClick=\{\(\) => this\.start\(\)\}>Verify seed phrase<\/button>/, 'the check of the words');
  assert.ok(HTML.includes("document.getElementById('arena-backup-cta').addEventListener('click'"), 'the lobby line opens Settings on the words');
});

test('#8435: a plain lobby shows the words of this tab\'s seed, also of a wallet from the login page; in a frame or a pocket it says where they are', () => {
  const body = slice('    const showPhrase = () => {', '    window.ARENA_SHOW_SEED = showPhrase;');
  const press = ({ from = 'imported', frame = false, pocket = false, short = false, nsec = false } = {}) => {
    const went = [], said = [], opened = [], notes = [];
    const w = newShortWallet(), hex = Buffer.from(w.seed).toString('hex');
    const rows = [{ hex, from, ...(short ? { entropy: Buffer.from(w.entropy).toString('hex') } : {}), ...(nsec ? { derived: true } : {}) }];
    const window = { ARENA_POCKET: pocket, ARENA_FRAME: frame, alert: (t) => said.push(t), ARENA_BROWSER_STORE: () => ({ getItem: (k) => (k === 'arena.seeds' ? JSON.stringify(rows) : 'https://arena-verify.github.io/login.html') }),
      ARENA_OUR_LOGIN: () => true, ArenaSeed: { open: (host, o) => opened.push(o), close: () => {} } };
    const el = () => ({ style: {}, className: '' });
    const kids = [], seedModal = { style: {}, querySelector: (q) => kids.find((k) => q.endsWith('.' + k.className)) || null, append: (c) => kids.push(c) };
    const show = pageFunction(PAGE, ['window', 'sessionStorage', 'location', 'walletSeed', 'ARENACLIENT', 'document', 'seedModal', 'backupStore', 'randomIndex', 'paintMoney'], body, '    return showPhrase;')(
      window, { getItem: () => from }, { assign: (u) => went.push(u) }, () => w.seed, { toHex: (u) => Buffer.from(u).toString('hex'), wordsFor, phraseFromSeed }, { createElement: el }, seedModal, () => null, () => 0, () => {});
    show();
    const note = opened.map((o) => o.note).join('');
    return { went, said, opened, note, w };
  };
  for (const from of ['imported', 'minted']) {
    const p = press({ from });
    assert.deepEqual(p.went, [], 'no navigation');
    assert.deepEqual(p.opened[0].words, phraseFromSeed(p.w.seed).phrase.split(' '), 'this tab\'s own seed');
    assert.equal(p.note, 'These 24 words open this wallet. If you wrote down 12 words for it, they still open it too.');
  }
  const twelve = press({ short: true });
  assert.deepEqual(twelve.opened[0].words, twelve.w.words);
  assert.equal(twelve.note, '');
  const nsec = press({ nsec: true });
  assert.deepEqual(nsec.opened, []);
  assert.match(nsec.said[0], /nsec/);
  const jsx = readFileSync(new URL('../../arena-web/src/arena/SeedModal.jsx', import.meta.url), 'utf8');
  assert.ok(jsx.indexOf('{note ? <div className="seed-why">{note}</div> : null}') > 0 && jsx.indexOf('{note ?') < jsx.indexOf('className="seed-grid"'), 'the sentence stands above the words');
  for (const where of [{ frame: true }, { pocket: true }]) {
    const p = press(where);
    assert.deepEqual([p.went, p.opened], [[], []]);
    assert.match(p.said[0], /Your words are on your login page/);
  }
});

test('#8435: the lobby\'s own Nostr login marks a seed the nsec gives on its kept row, and no other', () => {
  const body = slice('        if (got.derived || got.from === ', '\n');
  const mark = (got) => { let kept = JSON.stringify([{ hex: 'aa', from: 'imported' }, { hex: 'bb', from: 'minted' }]);
    const window = { ARENA_BROWSER_STORE: () => ({ getItem: () => kept, setItem: (k, v) => { kept = v; } }) };
    pageFunction(PAGE, ['window', 'got', 'hex'], body, '')(window, got, 'aa');
    return JSON.parse(kept).map((x) => !!x.derived); };
  assert.deepEqual(mark({ derived: true, from: 'event' }), [true, false]);
  assert.deepEqual(mark({ from: 'derived' }), [true, false]);
  assert.deepEqual(mark({ from: 'event', derived: false }), [false, false]);
});
