// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TWO LIVE TABS EACH SAID THE OTHER'S MONEY WAS "MERGING IN" (kanban #3779, feedback #508, UI 760): with two tabs of one browser open, on two
// phrases, the second tab said all 3,100 sat were merging in from other wallets. Each tab counts every other kept phrase's remembered balance
// (arena.wallet.known.<fed>.<phrase>) in its total, and #3561 keeps a live tab's balance counted - so both tabs claimed the other's sats as coming
// in. The user's ruling 2026-11-30, option (a): every tab keeps the full total; money another tab that is still open holds is said as "held in this
// browser's other tab", and "merging in" stays for money this tab is actually taking in.
// Here: index.html's ARENA_SUM_BALANCES, run as written for two tabs over one browser store, both phrases' locks held (two live tabs); then each
// tab's balance through the page's own painters - the header's tooltip, the lobby wallet bar's tooltip, the wallet panel's balance line and its
// "Other wallets" list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { readEcashTransfer, ecashTransferMsatInFlight, ecashIsFor } from '../src/ecash-transfer.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';
import { ArenaText, ArenaBits } from './arena-text.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const slice = (from, to) => { const a = HTML.indexOf(from); assert.ok(a > 0, `index.html holds ${from.slice(0, 60)}`); return HTML.slice(a, HTML.indexOf(to, a) + to.length); };
const SUM = slice('      window.ARENA_SUM_BALANCES = () => summing || (summing = (async () => {', '      })().finally(() => { summing = null; }));');
const HDR = slice('    function paintHeaderBalance() {', '\n    }\n');
const BAR = slice('    function paintWalletBar() {', '\n    }\n');
const MONEY = slice('    function paintMoney() {', '\n    }\n');
const OTHERS = slice('    let otherMerging = false;\n    function paintOtherWallets() {', '\n    }\n');

// the report's numbers: tab A's phrase holds 3,000 sat in 337ae01a, tab B's 100 sat in b18947f0 - 3,100 in this browser
const FA = '337ae01a'.padEnd(64, 'c'), FB = 'b18947f0'.padEnd(64, 'a');
const PA = 'a1'.repeat(32), PB = 'b2'.repeat(32);

function store() {
  const s = {};
  Object.defineProperties(s, {
    getItem: { value: (k) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null) },
    setItem: { value: (k, v) => { s[k] = String(v); } },
    removeItem: { value: (k) => { delete s[k]; } },
    key: { value: (i) => Object.keys(s)[i] ?? null },
    length: { get: () => Object.keys(s).length },
  });
  return s;
}
// the browser's Web Locks, as navigator.locks.query() lists them: the phrase locks the live tabs hold (the seed keeper's arena.phrase.<16>)
const locksOf = (live) => ({ locks: { query: async () => ({ held: live.map((p) => ({ name: 'arena.phrase.' + p.slice(0, 16), mode: 'exclusive' })), pending: [] }) } });

// one tab: its own phrase in sessionStorage, its own wallet open, the browser's shared store
function tab(L, { phrase, fed, msat, navigator }) {
  const window = { ARENA_WALLETS: new Map([[fed, { balanceMsat: async () => String(msat) }]]), ARENA_FED_LOADS: new Map(), ARENA_PHRASES_HELD_HERE: new Set(),
    ARENA_LOCK_WASM: async () => ({ default: async () => {} }) };
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? phrase : k === 'arena.tab.id' ? 'tab-' + phrase.slice(0, 4) : null) };
  window.sessionStorage = sessionStorage;
  const ARENACLIENT = { ...PL, readEcashTransfer, ecashTransferMsatInFlight, ecashIsFor, fromHex, ledgerFederations: () => [fed], seedRecovers: () => false, issuingMsat: async () => 0n };
  const make = new Function('window', 'ARENACLIENT', 'sessionStorage', 'walletSeed', 'vault', 'lastBalance', 'console', 'setTimeout', 'navigator',
    `let summing = null;\n${SUM}\nreturn window;`);
  return make(window, ARENACLIENT, sessionStorage, () => new Uint8Array(32), () => L, () => {}, { log() {}, warn() {} }, () => 0, navigator);
}

// the page's painters over one tab's balance
function surfaces(balance, { L, phrase }) {
  const els = {};
  const el = (id) => (els[id] = els[id] || { id, textContent: '', title: '', style: {} });
  for (const id of ['arena-hdr-sats', 'arena-wallet-bar', 'arena-wb-sats', 'arena-wb-pending', 'arena-money', 'arena-settings', 'arena-lobby-balance', 'arena-backup-notice',
    'arena-backup-warn', 'arena-settings-backup', 'arena-lobby-confirmed', 'arena-bal-confirmed', 'arena-lobby-pending', 'arena-bal-pending', 'arena-balance-line',
    'arena-money-why', 'arena-arriving-why', 'arena-other-wallets']) el(id);
  const document = { getElementById: (id) => (id === 'canvas' ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 430, height: 932 }) } : id === 'boot' ? null : els[id] || null),
    body: { classList: { contains: (c) => c === 'arena-own-client' } } };
  let others = null;
  const window = { ArenaText, ArenaBits, ARENA_WALLET_BALANCE: balance, unityInstance: {}, ARENA_UNITY_LOBBY: { showing: true, lobby: true, screen: [430, 932], balance: [56, 468, 318, 34] },
    ArenaWallet: { drawOthers: (_el, props) => { others = props; } }, ARENA_FED_LOADS: new Map([[FA, { invite: 'fedA' }], [FB, { invite: 'fedB' }]]), matchMedia: () => ({ matches: false }) };
  const ARENACLIENT = { backupLine: () => '', NO_BACKUP_LINE: 'This wallet has no backup.', phraseWalletEntries: (_L, hex, f) => ((hex === PA && f === FA) || (hex === PB && f === FB) ? 1 : 0),
    readEcashTransfer, ecashTransferMsatInFlight };
  pageFunction(PAGE, ['document', 'window', 'getComputedStyle'], [HDR, BAR], 'return paintWalletBar();')(document, window, () => ({ display: 'none' }));
  pageFunction(PAGE, ['document', 'window', 'ARENACLIENT', 'drivingNow', 'backupStore', 'walletSeed', 'isBackedUp', 'seedBroughtIn', 'backupLineNow', 'paintBackupNotice'], MONEY, 'return paintMoney();')(
    document, window, ARENACLIENT, () => false, () => ({}), () => 'seed', () => true, () => false, () => '', () => {});
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? phrase : k === 'arena.tab.id' ? 'tab-' + phrase.slice(0, 4) : null) };
  pageFunction(PAGE, ['document', 'window', 'ARENACLIENT', 'vault', 'sessionStorage', 'walletSeed'], OTHERS, 'return paintOtherWallets();')(
    document, window, ARENACLIENT, () => L, sessionStorage, () => new Uint8Array(32));
  return { header: els['arena-hdr-sats'], barTip: els['arena-wb-pending'].title, line: els['arena-balance-line'].textContent, others };
}

test('#3779: two live tabs - each keeps the full 3,100 sat, and says the other tab\'s money is held there, not merging in', async () => {
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: PA }, { hex: PB }]));
  const live = locksOf([PA, PB]);
  const A = tab(L, { phrase: PA, fed: FA, msat: 3000000n, navigator: live });
  const B = tab(L, { phrase: PB, fed: FB, msat: 100000n, navigator: live });
  // each tab's read writes its own phrase's remembered balance; a second round reads the other's
  await A.ARENA_SUM_BALANCES(); await B.ARENA_SUM_BALANCES(); await A.ARENA_SUM_BALANCES();
  for (const [t, phrase, other] of [[A, PA, 100], [B, PB, 3000]]) {
    const bal = t.ARENA_WALLET_BALANCE;
    const name = phrase === PA ? 'tab A' : 'tab B';
    assert.equal(bal.sats, 3100, `${name}: the full total stays`);
    assert.equal(bal.merging, other, `${name}: still not spendable here (#3561's sums unchanged)`);
    const s = surfaces(bal, { L, phrase });
    const said = other.toLocaleString('en-US') + ' sat of it held in this browser\'s other tab';
    assert.equal(s.header.textContent, '3,100 sat ⇄', `${name}: the header's total`);
    assert.equal(s.header.title, said, `${name}: header tooltip`);
    assert.equal(s.barTip, said, `${name}: lobby wallet bar tooltip`);
    assert.match(s.line, new RegExp(`\\(${other.toLocaleString('en-US')} sat of it held in this browser's other tab\\)`), `${name}: wallet panel balance line`);
    for (const [where, text] of [['header', s.header.title], ['wallet bar', s.barTip], ['balance line', s.line]])
      assert.doesNotMatch(text, /merging in/, `${name}: the ${where} calls the other live tab's money "merging in"`);
    assert.equal(s.others.mergingSats, 0, `${name}: the wallet panel says nothing is merging into this wallet now`);
    assert.deepEqual(s.others.wallets.map((w) => w.hex), [phrase === PA ? PB : PA], `${name}: the other wallet is still listed`);
    assert.equal(bal.held, other, `${name}: the other live tab's money is held there`);
  }
});

test('#3779: money this tab is actually taking in still reads "merging in" - a closed tab\'s phrase, and a kept e-cash copy on its way', async () => {
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: PA }, { hex: PB }]));
  // tab B was closed: its phrase's lock is gone, its remembered 100 sat is what tab A's merge takes in
  L.setItem('arena.wallet.known.' + FB.slice(0, 16) + '.' + PB.slice(0, 16), '100000');
  // and 250 sat handed over by another tab (#615), kept between the send and this tab's receive
  L.setItem('arena.ecash.pending.' + FA.slice(0, 16) + '.x1', JSON.stringify({ v: 3, state: 'kept', kind: 'merge', msat: '250000', from: 'b2b2b2b2 (another tab)', fromKey: PB.slice(0, 16), fed: FA, to: PA.slice(0, 16) }));
  const A = tab(L, { phrase: PA, fed: FA, msat: 3000000n, navigator: locksOf([PA]) });
  await A.ARENA_SUM_BALANCES();
  const bal = A.ARENA_WALLET_BALANCE;
  assert.equal(bal.sats, 3350);
  assert.equal(bal.merging, 350);
  assert.equal(bal.held || 0, 0, 'nothing is held by a live tab');
  const s = surfaces(bal, { L, phrase: PA });
  // kanban #6937: the copy made for this tab comes in; the closed tab's wallet waits for the tap
  assert.equal(bal.waiting, 100); assert.equal(bal.movable, 100); assert.deepEqual(bal.waitingFrom, [PB.slice(0, 8)]);
  assert.equal(s.header.title, '250 sat of it merging in from your other wallets in this browser; 100 sat of it in another wallet kept in this browser');
  assert.equal(s.barTip, '250 sat of it merging in from your other wallets in this browser\n100 sat of it in another wallet kept in this browser');
  assert.match(s.line, /\(250 sat of it still merging in from your other wallets in this browser; 100 sat of it in another wallet kept in this browser\)/);
  assert.doesNotMatch(s.header.title + s.barTip + s.line, /held in this browser's other tab/);
  assert.equal(s.others.mergingSats, 250);
});

test('#3779: one live tab and one closed tab - the live tab\'s money is held there, the closed tab\'s merging in, the total all of it', async () => {
  const PC = 'c3'.repeat(32);
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: PA }, { hex: PB }, { hex: PC }]));
  L.setItem('arena.wallet.known.' + FB.slice(0, 16) + '.' + PB.slice(0, 16), '100000');   // tab B, still open
  L.setItem('arena.wallet.known.' + FB.slice(0, 16) + '.' + PC.slice(0, 16), '40000');    // a closed tab's phrase
  const A = tab(L, { phrase: PA, fed: FA, msat: 3000000n, navigator: locksOf([PA, PB]) });
  await A.ARENA_SUM_BALANCES();
  const bal = A.ARENA_WALLET_BALANCE;
  assert.equal(bal.sats, 3140);
  assert.equal(bal.merging, 140);
  const s = surfaces(bal, { L, phrase: PA });
  assert.equal(s.header.title, '40 sat of it in another wallet kept in this browser; 100 sat of it held in this browser\'s other tab');
  assert.equal(s.barTip, '40 sat of it in another wallet kept in this browser\n100 sat of it held in this browser\'s other tab');
  assert.equal(s.others.mergingSats, 0);   // kanban #6937: nothing comes in by itself
  assert.equal(bal.held, 100);
  assert.equal(bal.parts.find((p) => p.federation.startsWith('b18947f0')).held, 100);
});

test('#3779: a phrase this tab\'s own collect or merge holds is not another tab\'s - its money is merging in here', async () => {
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: PA }, { hex: PB }]));
  L.setItem('arena.wallet.known.' + FB.slice(0, 16) + '.' + PB.slice(0, 16), '100000');
  const A = tab(L, { phrase: PA, fed: FA, msat: 3000000n, navigator: locksOf([PA, PB]) });
  A.ARENA_PHRASES_HELD_HERE.add(PB.slice(0, 16));
  await A.ARENA_SUM_BALANCES();
  assert.equal(A.ARENA_WALLET_BALANCE.merging, 100);
  assert.equal(A.ARENA_WALLET_BALANCE.held || 0, 0);
});
