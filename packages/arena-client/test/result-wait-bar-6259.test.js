// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BAR WHILE A ROUND'S RESULT AND PAYOUT ARE WAITED FOR IN THE LOBBY (kanban #6259): once the round a player staked in has ended - the result, its length
// unknown, with the time since the end; then, signed by the seats, the payout; gone once the sats are in the wallet, when the round is lost or far too late.
// The page's own /standing look and its own bar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { ArenaText, ArenaBits } from './arena-text.js';

const URL0 = new URL('../../../src/arena-ui/index.html', import.meta.url);
const PAGE = readFileSync(URL0, 'utf8');
const cut = (from, end) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(end, a); assert.ok(b > a, end); return PAGE.slice(a, b + end.length); };
const END = 1_000_000;
const seat = (o = {}) => ({ windowOpenMs: String(END), windowCloseMs: String(END + 60000), state: null, pendingMsat: null, kind: null, provisional: true, ...o });
const all = (o) => [seat(o), seat(o), seat(o)];

function bar(store = new Map()) {
  const made = () => { const attrs = {}; return { attrs, kids: [], style: {}, hidden: false, className: '', textContent: '', append(...n) { this.kids.push(...n); },
    setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } }; };
  const head = made(), own = new Set(), box = { clock: END + 5000, tick: null };
  const window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); } }, ARENA_WALLET_BALANCE: { sats: 5 } };
  const document = { getElementById: (id) => (id === 'arena-wallet-bar' ? head : null), createElement: made, body: { classList: { contains: (c) => own.has(c) } } };
  new Function('window', 'document', 'getComputedStyle', 'setInterval', 'Date', cut('    // THE BAR WHILE A PLAYER WAITS (kanban #6259)', '    // end of the wait bar (kanban #6259)'))(
    window, document, (el) => el, (f) => { box.tick = f; }, { now: () => box.clock });
  const el = head.kids[0];
  const see = () => { box.tick(); return el.hidden ? null : { at: el.attrs['data-at'], now: el.attrs['aria-valuenow'], label: el.attrs['aria-label'], cls: el.className, words: el.kids[1].textContent }; };
  const width = () => el.kids[0].kids[0].style.width;
  return { window, box, own, see, width };
}

test('#6259 nothing while the round runs; after its end the result with the time since; signed, the payout; in the wallet, gone', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = [all()];
  p.box.clock = END - 1000; assert.equal(p.see(), null, 'still running');
  p.box.clock = END + 75000;
  assert.deepEqual(p.see(), { at: '', now: undefined, label: 'Waiting for the result', cls: 'arena-wait unknown', words: 'Waiting for the result · 1 min 15 s' });
  p.window.ARENA_ROUNDS_AWAITED = [all({ kind: 'payout', pendingMsat: '180000', state: 'PROVISIONALLY_FINAL', provisional: false })];
  assert.deepEqual(p.see(), { at: '', now: '62', label: 'Waiting for the payout', cls: 'arena-wait', words: 'Waiting for the payment' });
  p.window.ARENA_ROUNDS_AWAITED = [];
  assert.equal(p.see(), null, 'collected: the note is gone');
});

test('#6259 a stake on its way back is said as that; a lost, settled, unanswered or far too late round shows nothing', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = [all({ kind: 'refund', state: 'VOID' })];
  assert.equal(p.see().words, 'Your stake comes back in about 1 minute');
  for (const [what, said] of [['lost', all({ kind: 'payout', pendingMsat: '0', provisional: false })], ['settled', all({ settled: 'ab' })], ['forfeit', all({ state: 'FORFEIT' })], ['no seat answered', []]]) {
    p.window.ARENA_ROUNDS_AWAITED = [said]; assert.equal(p.see(), null, what);
  }
  p.window.ARENA_ROUNDS_AWAITED = [all({ kind: 'payout', pendingMsat: '1', provisional: false })];
  p.box.clock = END + 660001; assert.equal(p.see(), null, '10 min past the window');
});

test('#6259 one seat\'s word does not make it signed, and nothing over a game', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = [[seat({ kind: 'payout', pendingMsat: '5' }), seat(), seat()]];
  assert.equal(p.see().label, 'Waiting for the result');
  p.own.add('arena-own-client'); assert.equal(p.see(), null);
  p.own.clear(); p.window.ARENA_PLAY_FRAME_END = () => {}; assert.equal(p.see(), null);
  p.window.ARENA_PLAY_FRAME_END = null; p.window.ARENA_OPR_IN_PLAY = () => true; assert.equal(p.see(), null);
});

test('#6259 the page\'s look at /standing hands the bar what each seat answered for this tab\'s rounds', async () => {
  const note = { roundIdHex: 'e4'.repeat(32), entryIdHex: 'aa'.repeat(32), nodes: ['https://a.example', 'https://b.example'] };
  const store = new Map([['arena.pending.' + note.roundIdHex + '.' + note.entryIdHex, JSON.stringify(note)]]);
  const vault = () => ({ length: store.size, key: (i) => [...store.keys()][i], getItem: (k) => store.get(k) ?? null, setItem() {}, removeItem() {} });
  const window = { ArenaText, ArenaBits, sessionStorage: { getItem: () => null } };
  const look = pageFunction(URL0, ['window', 'document', 'vault', 'ARENACLIENT', 'collectSeed', 'collectNote', 'paintMoney', 'pendingTip', 'fetch'],
    [cut('    async function lookThePending() {', '\n      paintMoney();\n      } finally { st.busy = false; }\n    }\n')], 'return lookThePending;')(
    window, { getElementById: () => null }, vault, { savedCollects: () => [] }, () => null, () => {}, () => {}, () => ({}),
    async () => ({ ok: true, json: async () => seat() }));
  await look();
  assert.deepEqual(window.ARENA_ROUNDS_AWAITED.map((x) => [...x]), [[seat(), seat()]]);
  assert.equal(window.ARENA_ROUNDS_AWAITED[0].key, note.roundIdHex + ':0');
});

// THE PAYOUT'S BAR BY THE TIME THE WINDOW REALLY HAS (kanban #6259, measured on a test network 12-23: a 30 s animation stood at 92 % for 373 s of a 10 minute window)
const TEN = 600_000;
const signed = (o = {}) => [Object.assign(all({ kind: 'payout', pendingMsat: '180000', provisional: false, state: 'PROVISIONALLY_FINAL', windowCloseMs: String(END + TEN), ...o }), { key: 'r1:0' })];
const at = (p, ms) => { p.box.clock = END + ms; const s = p.see(); return { now: s.now === undefined ? null : Number(s.now), width: p.width(), words: s.words }; };

test('#6259 a 10 minute window: the bar is where the time is, the words count down, the payment is the last part, longer than known says so', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = signed();
  assert.deepEqual(at(p, 30_000), { now: 4, width: '4%', words: 'Your payout is confirmed in about 10 minutes' });
  assert.deepEqual(at(p, 240_000), { now: 36, width: '36%', words: 'Your payout is confirmed in about 6 minutes' });
  assert.deepEqual(at(p, 530_000), { now: 80, width: '80%', words: 'Your payout is confirmed in about 1 minute' });
  assert.deepEqual(at(p, 570_000), { now: 86, width: '86%', words: 'Your payout is confirmed in under a minute' });
  assert.deepEqual(at(p, 615_000), { now: 93, width: '93%', words: 'Waiting for the payment' });
  p.window.ARENA_ROUNDS_AWAITED = signed({ state: 'FINAL' });
  assert.deepEqual(at(p, 620_000), { now: 93, width: '93%', words: 'Confirmed · paying it into your wallet' });
  assert.deepEqual(at(p, 660_000), { now: 100, width: '100%', words: 'Any moment now' });
});

test('#6259 a figure over the results signed so far is no payout yet (#6956): the result is still waited for', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = signed({ provisional: true });
  p.box.clock = END + 30000;
  assert.equal(p.see().label, 'Waiting for the result');
});

test('#6259 a market is final a minute after its close: the words and the bar count that minute', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = signed({ market: true, provisional: true, state: 'ATTESTED' });
  assert.deepEqual(at(p, 620_000), { now: 86, width: '86%', words: 'Your payout is confirmed in under a minute' });
  assert.deepEqual(at(p, 665_000), { now: 92, width: '92%', words: 'Waiting for the payment' });
  p.window.ARENA_ROUNDS_AWAITED = signed({ market: true, provisional: false, state: 'ATTESTED' });
  assert.equal(at(p, 670_000).words, 'Confirmed · paying it into your wallet');
});

test('#6259 a 60 s window is half way at half a minute, and a refund says stake', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = [all({ kind: 'refund', state: 'VOID' })];
  assert.deepEqual(at(p, 30_000), { now: 25, width: '25%', words: 'Your stake comes back in under a minute' });
  assert.deepEqual(at(p, 90_000), { now: 75, width: '75%', words: 'Your stake is on its way back' });
});

test('#6259 the bar never goes back: after a reload it is where the time is, and a window that closes later keeps what was shown', () => {
  const store = new Map();
  const p = bar(store);
  p.window.ARENA_ROUNDS_AWAITED = signed();
  assert.equal(at(p, 400_000).now, 60);
  const again = bar(store);
  again.window.ARENA_ROUNDS_AWAITED = signed();
  assert.equal(at(again, 402_000).now, 60);
  again.window.ARENA_ROUNDS_AWAITED = signed({ windowCloseMs: String(END + 1.5 * TEN) });
  assert.deepEqual(at(again, 404_000), { now: 60, width: '60%', words: 'Your payout is confirmed in about 8 minutes' });
});

test('#6259 never full beside a long wait: full is not kept, far ahead of the time the bar runs, and two rounds of one end keep their own', () => {
  const store = new Map();
  const p = bar(store);
  p.window.ARENA_ROUNDS_AWAITED = signed({ windowCloseMs: String(END + 60_000) });
  assert.equal(at(p, 125_000).now, 100);
  const other = signed()[0]; other.key = 'r2:0';
  p.window.ARENA_ROUNDS_AWAITED = [other];
  assert.equal(at(p, 130_000).now, 19, 'the other round of the same end starts where its own time is');
  p.window.ARENA_ROUNDS_AWAITED = signed();
  p.box.clock = END + 140_000;
  const s = p.see();
  assert.deepEqual([s.cls, s.now, p.width(), s.words], ['arena-wait unknown', undefined, '', 'Your payout is confirmed in about 8 minutes']);
});

test('#6259 one seat does not set the time, and no close a day away is read out', () => {
  const p = bar();
  const liar = signed();
  liar[0][0] = { ...liar[0][0], windowCloseMs: String(END + 9e10), market: true };   // nor does it add a market's minute
  p.window.ARENA_ROUNDS_AWAITED = liar;
  assert.equal(at(p, 30_000).words, 'Your payout is confirmed in about 10 minutes');
  p.window.ARENA_ROUNDS_AWAITED = signed({ windowCloseMs: String(END + 9e10) });
  p.box.clock = END + 5000;
  assert.equal(p.see().words, 'Result signed · waiting for the payout · 5 s');
});

test('#6259 no close known: it runs to and fro; no animation of its own stands in for the time', () => {
  const p = bar();
  p.window.ARENA_ROUNDS_AWAITED = [all({ kind: 'payout', pendingMsat: '5', provisional: false, windowCloseMs: null })];
  p.box.clock = END + 5000;
  const s = p.see();
  assert.equal(s.cls, 'arena-wait unknown'); assert.equal(s.words, 'Result signed · waiting for the payout · 5 s'); assert.equal(p.width(), '');
  assert.doesNotMatch(PAGE, /arena-wait-payout|data-at="payout"/);
});
