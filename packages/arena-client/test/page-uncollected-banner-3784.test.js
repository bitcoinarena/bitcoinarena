// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3784 (feedback #522, #570): the banner "Up to 2,000 sat you deposited could not be collected into your wallet" named no deposit,
// no time and no federation, said "up to", offered only "Report this", said "deposited" for a move's receive leg too, and flickered: the
// federation scan took off the line even the receives it kept (another phrase's, a claim that did not end), and the next resume put them
// back. Runs the page's own ARENA_MONEY_ALERT block (src/arena-ui/index.html) as storage-room-3802.test.js does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const start = html.indexOf('window.ARENA_MONEY_ALERT = (() => {');
const end = html.indexOf('\n    })();', start);
const src = html.slice(start, end) + '\n    })();';

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
function page(store = memStore()) {
  const cls = new Set();
  const kids = [];
  let writes = 0, text = '';
  const el = { get textContent() { return text; }, set textContent(v) { writes++; text = String(v); kids.length = 0; },
    classList: { add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) },
    appendChild: (k) => { kids.push(k); return k; } };
  const clicked = [];
  const w = { ARENA_BROWSER_STORE: () => store, ARENA_TRACK: () => {}, ARENA_TRACK_SIZE: () => 0, ARENA_DEPOSITS_AGAIN: () => { clicked.push('again'); return 1; } };
  const ctx = { window: w, console: { log() {}, error() {} }, setTimeout: (f) => f(), clearTimeout, BigInt, Map, Set, JSON, Number, String, Math, Date, isNaN,
    document: { getElementById: (id) => (id === 'arena-money-alert' ? el : id === 'arena-settings-go' ? { click: () => clicked.push('settings') }
      : id === 'arena-rescan' ? { disabled: false, click: () => clicked.push('rescan') } : id === 'arena-set-rescan' ? { scrollIntoView: () => {} } : null),
    createElement: () => ({ onclick: null, setAttribute() {} }), createTextNode: () => ({}) },
    location: { reload() {} }, ARENACLIENT: { packWallets: () => 0 } };
  vm.runInNewContext(src, ctx);
  return { alert: w.ARENA_MONEY_ALERT, el, shown: () => cls.has('show'), writes: () => writes, buttons: () => kids.filter((k) => k && 'onclick' in k), clicked, store };
}
const FED = '1111aaaa' + '0'.repeat(56);
const at = Date.UTC(2026, 10, 25, 22, 55, 12);

test('#3784 the line names the deposit: its exact amount, when it was made, its federation - never "up to" or "deposited"', () => {
  const p = page();
  // one deposit, an invoice per gateway made in the same minute (the reason "up to" existed): one amount
  p.alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at });
  p.alert.lost(FED, { operation: 'op-b', msat: '2000000', atMs: at + 3000 });
  console.log('#3784 MEASURED the line for #522\'s deposit:', JSON.stringify(p.el.textContent));
  assert.ok(p.shown());
  assert.match(p.el.textContent, /^Not collected into your wallet yet: 2,000 sat Lightning deposit \(made 25 Nov 22:55 UTC, federation 1111aaaa\)\. If its invoice was paid, Rescan claims it\./);
  assert.doesNotMatch(p.el.textContent, /up to|deposited/i);
});

test('#3784 a move\'s receive leg and an entry naming a round are said as what they are, not as a deposit', () => {
  const p = page();
  p.alert.lost(FED, { operation: 'op-m', msat: '116000', atMs: at, kind: 'move', row: { kind: 'moved-in', round: '84c62f56' + 'e'.repeat(56) } });
  p.alert.lost(FED, { operation: 'op-r', msat: '500000', atMs: at + 120000, kind: 'move', row: { kind: 'swapped-in' } });
  const t = p.el.textContent;
  console.log('#3784 a move and a swap:', JSON.stringify(t));
  assert.match(t, /^Not collected into your wallet yet, 616 sat in 2: 116 sat move from another federation \(made 25 Nov 22:55 UTC, federation 1111aaaa, round 84c62f56\); 500 sat swap from another federation/);
  assert.match(t, /Rescan looks for them again\./);
  assert.doesNotMatch(t, /deposit/i);
});

test('#3784 the line has Rescan and a close; the close puts it away until another receive is missing', () => {
  const p = page();
  p.alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at });
  const [rescan, close] = p.buttons();
  assert.ok(rescan && close, 'Rescan and the close are painted beside the words');
  rescan.onclick();
  assert.deepEqual(p.clicked, ['again', 'settings', 'rescan'], 'Rescan asks the receives again and runs Settings\' Rescan');
  close.onclick();
  assert.equal(p.shown(), false, 'closed');
  assert.deepEqual(JSON.parse(p.store.getItem('arena.money-alert.dismissed')), ['op-a']);
  p.alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at });
  assert.equal(p.shown(), false, 'the same receive again stays put away (the next load too: the browser keeps it)');
  assert.equal(page(p.store).alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at }), undefined);
  p.alert.lost(FED, { operation: 'op-n', msat: '1000000', atMs: at + 600000 });
  assert.ok(p.shown(), 'a new missing receive shows the line again');
});

test('#3784 no flicker: an unchanged line is not drawn again, and only receives the scan really ended leave it', () => {
  const p = page();
  p.alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at });
  const w = p.writes();
  p.alert.lost(FED, { operation: 'op-a', msat: '2000000', atMs: at });
  p.alert.settled([]);
  assert.equal(p.writes(), w, 'the same words are not painted again (each paint re-announced role=alert)');
  assert.ok(p.shown());
  // the page hands settled() only what the scan dropped from the browser's pending receives, not every receive it looked at
  assert.match(html, /still = new Set\(ARENACLIENT\.pendingDeposits\(vault\(\), ARENACLIENT\.fromHex\(k\)\)\.map\(\(p\) => String\(p\.operation\)\)\)[\s\S]{0,200}settled\(lostHere\.map\(\(p\) => String\(p\.operation\)\)\.filter\(\(o\) => still && !still\.has\(o\)\)\)/);
  // and Rescan resumes only a federation whose resume has ended
  assert.match(html, /window\.ARENA_DEPOSITS_AGAIN = \(\) => \{[\s\S]{0,200}RESUMING\.has\(k\)\) continue;/);
  assert.match(html, /\.then\(letGoPhrases, letGoPhrases\)\.finally\(\(\) => RESUMING\.delete\(k\)\);/);
});

test('#3784 a full store still says so beside the line', () => {
  const s = memStore();
  s.setItem(`arena.deposit.pending.${FED}.op-z`, JSON.stringify([{ operation: 'op-z', msat: '3464000', atMs: at }]));
  const p = page(s);
  p.alert.full();
  assert.match(p.el.textContent, /^Not collected into your wallet yet: 3,464 sat Lightning deposit \(made 25 Nov 22:55 UTC, federation 1111aaaa\)\..* This browser’s storage is full\.$/);
});
