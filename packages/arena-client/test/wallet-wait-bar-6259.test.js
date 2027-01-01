// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BAR WHILE THE WALLET IS OPENED OR RESTORED IN THE LOBBY (kanban #6259): a line at the foot of each header that moves with what is done - the
// federation found, the wallet open, the percent a recovery has read - says an unknown length with the seconds waited, and is gone with the balance, a
// failed open, the start screen and over a game. The page's own block and styles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inviteFederationId } from '../src/federations.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = PAGE.indexOf('    // THE BAR WHILE A PLAYER WAITS (kanban #6259)'), b = PAGE.indexOf('    // end of the wait bar (kanban #6259)', a);

function page({ seed = 'ab'.repeat(32) } = {}) {
  assert.ok(a > 0 && b > a, 'the page holds the wait bar');
  const made = (tag) => { const attrs = {}; return { tag, attrs, kids: [], style: {}, hidden: false, className: '', textContent: '', append(...n) { this.kids.push(...n); },
    setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } }; };
  const heads = { 'arena-wallet-bar': made('div'), 'arena-money': made('div') };
  const start = { display: 'none', getBoundingClientRect: () => ({ height: 400 }) };
  const own = new Set(), box = { clock: 1000, recovery: null, tick: null };
  const window = { sessionStorage: { getItem: () => seed }, ARENA_STILL_LOADING: (flag) => !window[flag] };
  const document = { getElementById: (id) => heads[id] || (id === 'arena-wallet-start' ? start : null), createElement: made, body: { classList: { contains: (c) => own.has(c) } } };
  new Function('window', 'document', 'ARENACLIENT', 'getComputedStyle', 'setInterval', 'Date', PAGE.slice(a, b))(
    window, document, { recoveryNow: () => box.recovery, inviteFederationId, toHex }, (el) => el, (f) => { box.tick = f; }, { now: () => box.clock });
  const bars = Object.values(heads).map((h) => h.kids[0]);
  const see = (i = 0) => { box.tick(); const el = bars[i], [track, words] = el.kids; return { hidden: el.hidden, at: el.attrs['data-at'], now: el.attrs['aria-valuenow'], text: el.attrs['aria-valuetext'],
    label: el.attrs['aria-label'], cls: el.className, width: track.kids[0].style.width, words: words.textContent }; };
  return { window, box, bars, start, own, see };
}

test('#6259 one progress bar in each header, hidden with no wallet in the tab', () => {
  const p = page({ seed: null });
  assert.equal(p.bars.length, 2);
  for (const el of p.bars) assert.equal(el.attrs.role, 'progressbar');
  assert.equal(p.see(0).hidden, true); assert.equal(p.see(1).hidden, true);
});

test('#6259 an open moves by what happened, never back, and goes with the balance', () => {
  const p = page();
  assert.deepEqual([p.see().hidden, p.see().at, p.see().now, p.see().label], [false, 'open0', '0', 'Opening your wallet']);
  p.window.ARENA_LEDGER_LOBBY = { federation: 'fed1' }; p.window.ARENA_WALLET_EARLY = {};
  assert.deepEqual([p.see().at, p.see().now], ['open1', '1']);
  p.window.ARENA_WALLET_EARLY_MS = 900;
  assert.deepEqual([p.see().at, p.see(1).at], ['open2', 'open2']);
  p.window.ARENA_LEDGER_LOBBY = null; p.window.ARENA_WALLET_EARLY_MS = 0;
  assert.equal(p.see().at, 'open2', 'never back');
  p.window.ARENA_WALLET_BALANCE = { sats: 5 };
  assert.equal(p.see().hidden, true); assert.equal(p.see(1).hidden, true);
});

test('#6259 a restore: unknown length with the seconds until the first slice, then the percent read; gone when it ends', () => {
  const p = page();
  p.box.recovery = { percent: null };
  p.see(); p.box.clock += 12000;
  assert.deepEqual(p.see(), { hidden: false, at: '', now: undefined, text: '12 s', label: 'Restoring your wallet', cls: 'arena-wait unknown', width: '', words: 'Restoring your wallet · 12 s' });
  p.box.recovery = { percent: 42 };
  assert.deepEqual(p.see(), { hidden: false, at: '', now: '42', text: undefined, label: 'Restoring your wallet', cls: 'arena-wait', width: '42%', words: '' });
  p.window.ARENA_WALLET_BALANCE = { sats: 5 };
  assert.equal(p.see().words, 'Restoring your wallet', 'the header shows a balance: the bar says what it is');
  p.box.recovery = null;
  assert.equal(p.see().hidden, true);
});

test('#6259 gone on a failed open, once the read is over, on the start screen, for a new wallet and over a game', () => {
  const gone = (change, what) => { const p = page(); assert.equal(p.see().hidden, false); change(p); assert.equal(p.see().hidden, true, what); };
  gone((p) => { p.window.ARENA_BALANCE_TRIED = true; }, 'read over, with or without a balance');
  gone((p) => { p.start.display = 'block'; }, 'the start screen waits for the player');
  gone((p) => { p.window.ARENA_NEW_WALLET = true; }, 'a new wallet holds nothing');
  gone((p) => { p.window.ARENA_PLAY_FRAME_END = () => {}; }, 'a framed game');
  gone((p) => { p.own.add('arena-own-client'); }, 'a game client');
  const p = page(); p.window.ARENA_WALLET_EARLY = {}; p.see(); p.window.ARENA_WALLET_EARLY = null;
  assert.equal(p.see().hidden, true, 'the open failed');
});

test('#6259 each step creeps short of the next, and nothing moves under reduced motion', () => {
  const step = (n) => { const m = new RegExp(`\\[data-at="open${n}"\\] \\.t i \\{ width: (\\d+)%;[^\\n]*@keyframes arena-wait-open${n} \\{ to \\{ width: (\\d+)%`).exec(PAGE); return [Number(m[1]), Number(m[2])]; };
  const s = [step(0), step(1), step(2), [100, 100]];
  for (let i = 0; i < 3; i++) assert.ok(s[i][0] < s[i][1] && s[i][1] < s[i + 1][0], 'step ' + i);
  assert.match(PAGE, /@media \(prefers-reduced-motion: reduce\) \{ \.arena-wait \.t i \{ animation: none !important;/);
});

test('#7016 only an older federation is still read back, the lobby\'s own wallet is open: no "Restoring your wallet"', () => {
  // the lobby names its federation by an invite, the wallets and the read by its id (kanban #8604: compared as they stand, the bar was never quiet)
  const INVITE = 'fed11qgqzc2nhwden5te0vejkg6tdd9h8gepwvejkg6tdd9h8garhduhx6at5d9h8jmn9wshxxmmd9uqqzgxg6s3evnr6m9zdxr6hxkdkukexpcs3mn7mj3g5pc5dfh63l4tj6g9zk4er';
  const A = toHex(inviteFederationId(INVITE)), B = 'bb'.repeat(32), p = page();
  p.box.recovery = { federation: B, done: 1, total: 4, percent: 25 };
  p.window.ARENA_LEDGER_LOBBY = { federation: INVITE }; p.window.ARENA_WALLETS = new Map([[B, {}]]); p.window.ARENA_WALLET_BALANCE = { sats: 100 };
  assert.equal(p.see(0).hidden, false, 'the lobby\'s own wallet is not open yet');
  assert.match(p.see(0).label, /Restoring your wallet/);
  p.window.ARENA_WALLETS.set(A, {});
  assert.equal(p.see(0).hidden, true, 'it is open');
  p.box.recovery = { federation: A, done: 1, total: 4, percent: 25 };
  assert.equal(p.see(0).hidden, false, 'its own wallet is read back');
  assert.match(p.see(0).label, /Restoring your wallet/);
});
