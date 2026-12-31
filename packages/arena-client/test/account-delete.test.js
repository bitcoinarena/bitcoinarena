// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DELETE THIS ACCOUNT FROM THIS BROWSER (2026-10-11: "Im settings screen gibt es die Möglichkeit seinen
// Account wieder zu löschen um sich mit Nostr oder ähnlich einzuloggen"). Measured on the page's own code and the client's:
// this tab's phrase leaves the tab and the browser's kept list, the wallet data of that phrase goes and no other phrase's,
// the Nostr login is forgotten, nothing is done during a live run, and the reloaded tab takes no other kept phrase - it
// opens on the start screen (Nostr, restore, create) - until it holds a phrase again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { forgetPhrase, phraseStoresHeld, phraseWalletEntries, walletSecretFor, walletStoreFor, markSeedRecover, seedRecovers } from '../src/page-lock.js';
import { sha256, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, map: m }; };
const A = 'aa'.repeat(32), B = 'bb'.repeat(32), FED = 'f0'.repeat(32);
const dbOf = (hex) => `arena.walletdb.${FED.slice(0, 16)}.${toHex(sha256(walletSecretFor(fromHex(hex), fromHex(FED)))).slice(0, 16)}.`;

test('forgetPhrase removes that phrase\'s wallet data and recover mark, and no other phrase\'s', () => {
  const L = store();
  L.setItem(`arena.ledger.${FED}`, '[]');
  for (const [h, n] of [[A, 3], [B, 2]]) for (let i = 0; i < n; i++) L.setItem(dbOf(h) + 'k' + i, 'v');
  markSeedRecover(L, A);
  assert.deepEqual([phraseWalletEntries(L, A), phraseWalletEntries(L, B)], [3, 2]);
  assert.equal(forgetPhrase(L, A), 4, 'three entries and the recover mark');
  assert.deepEqual([phraseWalletEntries(L, A), phraseWalletEntries(L, B)], [0, 2], 'the other phrase\'s wallet stays');
  assert.equal(seedRecovers(L, fromHex(A)), false);
  assert.equal(L.getItem(`arena.ledger.${FED}`), '[]');
  assert.equal(forgetPhrase(L, 'not a phrase'), 0);
});

const from = HTML.indexOf('function arenaSeedKeeper(');
const Keeper = pageFunction(PAGE, [], HTML.slice(from, HTML.indexOf('\n    try {\n      window.ARENA_SEED_KEEPER', from)), '; return arenaSeedKeeper;')();
const open = (L, T) => Keeper({ L, T, now: () => 1e6, every: () => {}, on: () => {}, random: () => 'tab' + Math.random() });

test('the reloaded tab of a deleted account takes no other kept phrase, until it holds one again', () => {
  const L = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: B, from: 'minted', at: 1 }]));
  const plain = store(); open(L, plain);
  assert.equal(plain.getItem('arena.player.seed'), B, 'a plain new tab takes the free kept phrase');
  const T = store(); T.setItem('arena.wallet.fresh', '1');
  const k = open(L, T);
  assert.equal(T.getItem('arena.player.seed'), null, 'the deleted account\'s tab takes none: the start screen shows');
  T.setItem('arena.player.seed', A); k.beat();       // logged in again (Nostr, restore or create)
  assert.equal(T.getItem('arena.wallet.fresh'), null);
  assert.ok(JSON.parse(L.getItem('arena.seeds')).some((x) => x.hex === A), 'and its phrase is kept as any other');
});

const ACTION = HTML.slice(HTML.indexOf('    window.ARENA_DELETE_ACCOUNT = () => {'), HTML.indexOf('\n    (function accountCard() {'));
function page({ live = false, out = 0 } = {}) {
  const L = store(), S = store(), local = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: A, from: 'minted', at: 1 }, { hex: B, from: 'minted', at: 2 }]));
  L.setItem('arena.seed.held.' + A.slice(0, 16), '{"tab":"t","at":1}');
  L.setItem('arena.nostr', '{"npub":"npub1x"}'); local.setItem('arena.nostr', '{"npub":"npub1x"}'); local.setItem('arena.nwc', 'nostr+walletconnect://x');
  S.setItem('arena.player.seed', A); S.setItem('arena.player.seed.from', 'imported');
  const forgot = [];
  // kanban #2946: the page clears the browser's Nostr login and its wallet connection through ARENA_BROWSER_STORE (its localStorage)
  const window = { ARENA_UNITY_LOBBY: { showing: !live }, ARENA_BROWSER_STORE: () => local };
  const fn = pageFunction(PAGE, ['window', 'vault', 'sessionStorage', 'localStorage', 'ARENACLIENT', 'console'], ACTION, 'return window.ARENA_DELETE_ACCOUNT;');
  const del = fn(window, () => L, S, local, { forgetPhrase: (s, h, said) => { forgot.push(h); if (said) said.held = out; return 5; }, shutWalletStores: (why) => { forgot.push(why); } }, { log: () => {} });
  return { del, L, S, local, forgot };
}

test('delete: this tab\'s phrase, its wallets and the Nostr login are forgotten; another kept phrase stays; refused during a run', () => {
  const p = page();
  assert.deepEqual(p.del(), { ok: true, forgot: 5, held: 0 });
  assert.deepEqual(p.forgot, [A, 'this account was deleted from this browser'], 'no open wallet writes after its rows are gone');
  assert.equal(p.S.getItem('arena.player.seed'), null);
  assert.equal(p.S.getItem('arena.wallet.fresh'), '1');
  assert.deepEqual(JSON.parse(p.L.getItem('arena.seeds')).map((x) => x.hex), [B], 'only this tab\'s phrase leaves the kept list');
  assert.equal(p.L.getItem('arena.seed.held.' + A.slice(0, 16)), null);
  assert.deepEqual([p.L.getItem('arena.nostr'), p.local.getItem('arena.nostr')], [null, null], 'the Nostr login is forgotten');
  assert.equal(p.local.getItem('arena.nwc'), null, 'and the wallet it connected');
  const q = page({ live: true });
  assert.deepEqual(q.del(), { ok: false, why: 'A round is running in this tab - finish it first.' });
  assert.equal(q.S.getItem('arena.player.seed'), A, 'nothing removed during a run');
  assert.deepEqual(q.forgot, []);
  assert.equal(q.local.getItem('arena.nostr'), '{"npub":"npub1x"}', 'the Nostr login stays during a run');
});

test('the Account card asks before it deletes: the balance said, "I have my 24 words or my Nostr key" ticked first', () => {
  // the card is React's (kanban #564, arena-web SettingsCards: AccountCard); the page hands it what the wallet holds and the delete
  const src = readFileSync(new URL('../../arena-web/src/arena/SettingsCards.jsx', import.meta.url), 'utf8');
  const card = src.slice(src.indexOf('export class AccountCard'));
  assert.match(card, /Delete this account from this browser/);
  assert.match(card, /<button id="arena-acct-go" type="button" className="primary danger" disabled=\{!saved\}/, 'disabled until the box is ticked');
  // since #4406 (7c6659865) the app framed by the login page signs out through the frame after a delete; on its own it reloads as before
  assert.match(HTML, /onDelete: \(\) => window\.ARENA_DELETE_ACCOUNT\(\), onDeleted: \(\) => \(window\.ARENA_FRAME \? window\.ARENA_FRAME\.signOut\(\) : location\.reload\(\)\)/);
  assert.match(card, /I have my 24 words or my Nostr key/);
});

// A PAYMENT STILL OUT IS SAID BEFORE THE DELETE, AND ANSWERED BY IT (kanban #7958)
const RUNNING = `a1${'ab'.repeat(32)}000084${'ab'.repeat(32)}00`;
const OUT_SENTENCE = 'A payment from this wallet is still on its way. If it fails, the money comes back only in this browser, and only when you sign in again the same way.';
function kept(running) {
  const L = store();
  L.setItem(`arena.ledger.${FED}`, '[]');
  const s = walletStoreFor(L, fromHex(FED), walletSecretFor(fromHex(A), fromHex(FED)));
  for (const k of ['2f', '31', ...(running ? [RUNNING] : [])]) s.put(k, '00'.repeat(20));
  return L;
}

test('phraseStoresHeld counts what forgetPhrase keeps for a payment, and changes nothing', () => {
  for (const [running, n] of [[true, 1], [false, 0]]) {
    const L = kept(running), before = [...L.map];
    assert.equal(phraseStoresHeld(L, A), n);
    assert.equal(phraseStoresHeld(L, B), 0, 'another phrase holds none');
    assert.deepEqual([...L.map], before);
    const said = {};
    forgetPhrase(L, A, said);
    assert.equal(said.held, n);
  }
  assert.equal(phraseStoresHeld(kept(true), 'not a phrase'), 0);
});

test('delete with a payment out: the answer says how many wallets stayed', () => {
  assert.deepEqual(page({ out: 1 }).del(), { ok: true, forgot: 5, held: 1 });
});

test('the Account card says a payment is still out before the delete; with none its words are as before', () => {
  const CARD = HTML.slice(HTML.indexOf('    (function accountCard() {'), HTML.indexOf('\n    const showPhrase = () => {'));
  const holds = (L, balance) => {
    let got = null;
    const window = { ARENA_BROWSER_STORE: () => store(), ARENA_WALLET_BALANCE: balance, ArenaSettings: { account: (el, props) => { got = props; } } };
    const S = store(); S.setItem('arena.player.seed', A);
    pageFunction(PAGE, ['window', 'vault', 'sessionStorage', 'document', 'ARENACLIENT'], CARD, '')(window, () => L, S, { getElementById: () => null }, { phraseStoresHeld });
    return got.holds();
  };
  const said = 'This wallet holds 1,500 sat and 20 sat pending. Withdraw it first.';
  assert.equal(holds(kept(false), { sats: 1500, pending: 20 }), said);
  assert.equal(holds(kept(false), null), '');
  assert.equal(holds(kept(true), { sats: 1500, pending: 20 }), `${said} ${OUT_SENTENCE}`);
  assert.equal(holds(kept(true), null), OUT_SENTENCE, 'said with no balance known as well');
});

// kanban #7958: a payment may have begun between the question and the delete: it is said, and asked again, before anything goes.
test('#7958 the Account card deletes only what was last said: a payment begun since the question is said first, then the page is left at once', () => {
  const src = readFileSync(new URL('../../arena-web/src/arena/SettingsCards.jsx', import.meta.url), 'utf8');
  const at = src.indexOf('  remove() {'), remove = Function(`return function ${src.slice(at, src.indexOf('\n  render()', at)).trim()}`)();
  let now = '', gone = 0, left = 0, result = { ok: true };
  const card = { props: { holds: () => now, onDelete: () => { if (result.ok) gone++; return result; }, onDeleted: () => left++ }, state: { asking: true, holds: '', saved: true }, setState(x) { Object.assign(card.state, x); } };
  now = OUT_SENTENCE; remove.call(card);
  assert.deepEqual([gone, left, card.state.holds, card.state.saved, card.state.asking], [0, 0, OUT_SENTENCE, false, true], 'said, nothing deleted');
  card.state.saved = true; remove.call(card);
  assert.deepEqual([gone, left, card.state.why], [1, 1, 'Deleted from this browser - opening the start screen']);
  result = { ok: false, why: 'a run is under way' }; remove.call(card);
  assert.deepEqual([gone, left, card.state.why], [1, 1, 'a run is under way']);
});

test('#7958 a store with a payment out, of a federation the page knows but this browser keeps no history for, is named before and after the delete; nothing of that federation is removed', () => {
  const OTHER = 'e1'.repeat(32);
  for (const [row, n] of [[RUNNING, 1], [`a2${'ab'.repeat(32)}000084${'ab'.repeat(32)}00`, 0]]) {
    const L = store(); walletStoreFor(L, fromHex(OTHER), walletSecretFor(fromHex(A), fromHex(OTHER))).put(row, '00');
    const before = [...L.map];
    assert.equal(phraseStoresHeld(L, A), 0, 'a federation nobody named cannot be matched');
    assert.equal(phraseStoresHeld(L, A, [OTHER.toUpperCase(), 'not one']), n);
    assert.equal(phraseStoresHeld(L, B, [OTHER]), 0, 'another phrase holds none');
    const said = {};
    assert.equal(forgetPhrase(L, A, said, [OTHER]), 0);
    assert.equal(said.held, n);
    assert.deepEqual([...L.map], before);
  }
});

test('#7958 the page hands the federations it knows to the question before the delete and to the delete', () => {
  const card = HTML.slice(HTML.indexOf('    (function accountCard() {'), HTML.indexOf('\n    const showPhrase = () => {'));
  const F = 'e1'.repeat(32), G = 'e2'.repeat(32), window = { ARENA_FED_LOADS: new Map([[F, 0]]), ARENA_WALLETS: new Map([[G, 0]]), ARENA_BROWSER_STORE: () => store(), ArenaSettings: { account: (el, props) => { window.props = props; } } };
  const S = store(); S.setItem('arena.player.seed', A);
  let asked = null;
  pageFunction(PAGE, ['window', 'vault', 'sessionStorage', 'document', 'ARENACLIENT'], card, '')(window, () => kept(false), S, { getElementById: () => null }, { phraseStoresHeld: (s, h, feds) => { asked = feds; return 0; } });
  window.props.holds();
  assert.deepEqual(asked, [F, G]);
  let told = null;
  const w2 = { ARENA_UNITY_LOBBY: { showing: true }, ARENA_FED_LOADS: new Map([[F, 0]]), ARENA_WALLETS: new Map([[G, 0]]), ARENA_BROWSER_STORE: () => store() };
  const local = store(), S2 = store(), L = store(); S2.setItem('arena.player.seed', A);
  pageFunction(PAGE, ['window', 'vault', 'sessionStorage', 'localStorage', 'ARENACLIENT', 'console'], ACTION, 'return window.ARENA_DELETE_ACCOUNT;')(w2, () => L, S2, local, { forgetPhrase: (s, h, said, feds) => { told = feds; return 0; } }, { log: () => {} })();
  assert.deepEqual(told, [F, G]);
});

// kanban #8262: a kept list that does not read holds other phrases still - the delete does not write it
test('#8262 delete with a damaged list: the text stands unchanged, the rest of the delete happened', () => {
  for (const text of [`[{"hex":"${B}","from":"pocket"},{"hex":"cc`, '{"a":1}', 'null']) {
    const p = page();
    p.L.setItem('arena.seeds', text);
    assert.deepEqual(p.del(), { ok: true, forgot: 5, held: 0 }, text);
    assert.equal(p.L.getItem('arena.seeds'), text, 'not written');
    assert.equal(p.L.getItem('arena.seed.held.' + A.slice(0, 16)), null);
    assert.deepEqual([p.L.getItem('arena.nostr'), p.local.getItem('arena.nostr'), p.local.getItem('arena.nwc')], [null, null, null]);
    assert.equal(p.S.getItem('arena.player.seed'), null);
    assert.equal(p.S.getItem('arena.wallet.fresh'), '1');
  }
});

// kanban #8355: a pocket's own seed is the only key of its sats - a delete in a tab that nothing frames must not remove it.
const P = 'cc'.repeat(32);
const WHY_POCKET = 'This browser plays from a play wallet that can still hold sats, and deleting it here would lose them. Log out instead: your sats stay.';
// the client the page ships, not the modules it is built from: what is gone is gone by the code a browser runs
const BUILT = () => Function(`${readFileSync(new URL('../../../src/arena-ui/arena-client.js', import.meta.url), 'utf8')}\nreturn ARENACLIENT;`)();
function playTab({ from = 'pocket', framed = false } = {}) {
  const L = store(), S = store(), local = store();
  L.setItem('arena.seeds', JSON.stringify([{ hex: P, from, at: 1 }, { hex: B, from: 'minted', at: 2 }]));
  L.setItem('arena.seed.held.' + P.slice(0, 16), '{"tab":"t","at":1}');
  L.setItem('arena.nostr', '{"npub":"npub1x"}'); local.setItem('arena.nostr', '{"npub":"npub1x"}'); local.setItem('arena.nwc', 'nostr+walletconnect://x');
  L.setItem(`arena.ledger.${FED}`, '[]');
  for (let i = 0; i < 3; i++) L.setItem(dbOf(P) + 'k' + i, 'v');
  markSeedRecover(L, P);
  S.setItem('arena.player.seed', P); S.setItem('arena.player.seed.from', from);
  const window = { ARENA_UNITY_LOBBY: { showing: true }, ARENA_BROWSER_STORE: () => local, ...(framed && { ARENA_TO_LOGIN: () => {} }) };
  const del = pageFunction(PAGE, ['window', 'vault', 'sessionStorage', 'localStorage', 'ARENACLIENT', 'console'], ACTION, 'return window.ARENA_DELETE_ACCOUNT;')(window, () => L, S, local, BUILT(), { log: () => {} });
  const all = () => [[...L.map], [...S.map], [...local.map]];
  // every key that left or changed since `before`, by store
  const gone = (before) => ['L', 'S', 'local'].flatMap((n, i) => { const now = new Map(all()[i]); return before[i].filter(([k, v]) => now.get(k) !== v).map(([k]) => `${n} ${k}${now.has(k) ? ' (changed)' : ''}`); });
  return { del, L, S, all, gone };
}
const rows = (L) => JSON.parse(L.getItem('arena.seeds')).map((x) => x.hex);

test('#8355 delete in a play wallet tab that nothing frames: refused, its row, wallet data, seed and mark stay byte for byte', () => {
  const p = playTab(), before = p.all();
  const got = p.del();
  assert.deepEqual(p.gone(before), [], 'keys gone or changed by the delete');
  assert.equal(phraseWalletEntries(p.L, P), 3, 'the play wallet\'s data is still there');
  assert.deepEqual(rows(p.L), [P, B], 'its row is still in the kept list');
  assert.deepEqual([p.S.getItem('arena.player.seed'), p.S.getItem('arena.player.seed.from')], [P, 'pocket'], 'the tab keeps its seed and its mark');
  assert.deepEqual(p.all(), before, 'nothing else changed');
  assert.deepEqual(got, { ok: false, why: WHY_POCKET });
});

test('#8355 control: the same tab with a seed that is not from a play wallet is deleted as before', () => {
  const p = playTab({ from: 'imported' });
  assert.deepEqual(p.del(), { ok: true, forgot: 4, held: 0 });
  assert.equal(phraseWalletEntries(p.L, P), 0);
  assert.deepEqual(rows(p.L), [B]);
  assert.equal(p.S.getItem('arena.player.seed'), null);
});

test('#8355 control: a play wallet tab inside the login page\'s frame is deleted as before (the login page keeps the pocket)', () => {
  const p = playTab({ framed: true });
  assert.deepEqual(p.del(), { ok: true, forgot: 4, held: 0 });
  assert.equal(phraseWalletEntries(p.L, P), 0);
  assert.deepEqual(rows(p.L), [B]);
  assert.equal(p.S.getItem('arena.player.seed'), null);
});
