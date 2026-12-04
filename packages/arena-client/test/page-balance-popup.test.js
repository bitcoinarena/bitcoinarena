// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BALANCE POPUP (kanban #545): the page's own popup code, run on a small fake document - each federation that holds funds with its
// health; a HALTED one says when it pays back, in blocks and time; with the debug toggle on, every federation with its capacity and a
// Deposit here that opens the deposit fixed to that federation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { federationHealth, reimbursementOf, capacityOf, medianBlockSeconds, explorerBaseFor } from '../src/balance-view.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const at = HTML.indexOf('      const splitEl = () => document.getElementById(\'arena-bal-split\');');
const SRC = HTML.slice(at, HTML.indexOf('      for (const sel of [\'#arena-wallet-bar .wb-bal\'', at));

// window.ArenaBalance.drawSplit as the page's bundle draws it (kanban #564), its parts as plain nodes of the fake document
const drawSplit = (mk) => (host, p) => {
  host.textContent = '';
  const h = mk('h4'); h.textContent = p.title; host.append(h);
  if (p.empty) { const r = mk('div'); r.className = 'row'; r.textContent = p.empty; host.append(r); }
  for (const x of p.rows) {
    const r = mk('div'); r.className = 'row'; const left = mk('div');
    const f = mk('div'); f.className = 'fed'; f.textContent = 'Federation ' + x.federation.slice(0, 8) + '\u2026';
    const s = mk('div'); s.className = 'st'; const dot = mk('span'); dot.className = 'hl ' + x.level; s.append(dot, { textContent: x.label });
    left.append(f, s);
    if (x.note) { const n = mk('div'); n.className = 'note'; n.textContent = x.note; left.append(n); }
    const v = mk('b'); v.textContent = x.value; r.append(left, v); host.append(r);
  }
  if (p.total) { const t = mk('div'); t.className = 'row total'; const a = mk('div'); a.textContent = p.total.label; const v = mk('b'); v.textContent = p.total.value; t.append(a, v); host.append(t); }
  // the debug rows the page hands it (kanban #564: BalanceSplit draws them under the total)
  if (p.debug) {
    const h2 = mk('div'); h2.className = 'dbg-h'; h2.textContent = 'All federations (debug) \u00b7 ' + p.debug.rows.length; host.append(h2);
    for (const x of p.debug.rows) {
      const r = mk('div'); r.className = 'row'; const left = mk('div');
      const f = mk('div'); f.textContent = 'Federation ' + x.federation.slice(0, 8) + '\u2026';
      const s = mk('div'); s.textContent = x.state; const c = mk('div'); c.textContent = x.cap; left.append(f, s, c);
      if (x.note) { const n = mk('div'); n.className = 'note bad'; n.textContent = x.note; left.append(n); }
      const b = mk('button'); b.className = 'dep-here'; b.disabled = !x.canDeposit; b.addEventListener('click', (e) => { e.stopPropagation(); x.onDeposit(); });
      r.append(left, b); host.append(r);
    }
  }
};
function fakeDom() {
  const mk = (tag) => {
    const n = { tag, className: '', style: {}, children: [], listeners: {}, disabled: false, title: '', type: '',
      _text: '', get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); this.children = []; },
      append(...xs) { for (const x of xs) this.children.push(typeof x === 'string' ? { textContent: x } : x); },
      addEventListener(k, f) { this.listeners[k] = f; }, get childElementCount() { return this.children.length; },
      prepend(x) { this.children.unshift(x); }, removeChild(x) { this.children.splice(this.children.indexOf(x), 1); }, get firstChild() { return this.children[0] || null; }, get lastChild() { return this.children[this.children.length - 1] || null; } };
    return n;
  };
  const split = mk('div'); split.style.display = 'none';
  return { split, mk, document: { getElementById: (id) => (id === 'arena-bal-split' ? split : null), createElement: mk, createTextNode: (t) => ({ textContent: t }) } };
}
const ARENACLIENT = { federationHealth, reimbursementOf, capacityOf, medianBlockSeconds, explorerBaseFor };
const A = 'aa'.repeat(32), H = 'bb'.repeat(32), C = 'cc'.repeat(32);
const loads = new Map([
  [A, { status: 'OPEN', federation: A, load: 0.72, reserveSats: '108000', exposureCapSats: '150000', signers: 7, invite: 'fed1a', network: 'testnet4' }],
  [H, { status: 'HALTED', federation: H, height: 157064, reserveSats: '0', exposureCapSats: '0', invite: 'fed1h', network: 'testnet4' }],
  [C, { status: 'OPEN', federation: C, load: 0.1, reserveSats: '15000', exposureCapSats: '150000', invite: 'fed1c', network: 'testnet4' }],
]);
function run({ debug }) {
  const { split, mk, document } = fakeDom();
  const opened = [];
  const window = { ArenaBalance: { drawSplit: drawSplit(mk) }, ARENA_WALLET_BALANCE: { sats: 3000, parts: [{ federation: A, sats: 2000 }, { federation: H, sats: 1000 }] }, ARENA_FED_LOADS: loads,
    ARENA_BROWSER_STORE: () => ({ getItem: (k) => (k === 'arena.debugFederations' && debug ? '1' : null) }) };
  const fetch = async (u) => (u.endsWith('/blocks/tip/height') ? { text: async () => '157070' } : { json: async () => [5000, 3800, 2600, 1400].map((timestamp) => ({ timestamp })) });
  const openMoney = (...a) => { opened.push(a); return Promise.resolve({ ok: true }); };
  new Function('document', 'window', 'ARENACLIENT', 'fetch', 'openMoney', 'AbortSignal', SRC)(document, window, ARENACLIENT, fetch, openMoney, { timeout: () => undefined });
  return { split, window, opened };
}
const flat = (n) => [n, ...(n.children || []).flatMap(flat)];

test('the federations that hold funds, each with its health; a halted one says when it pays back once the chain is read', async () => {
  const { split, window } = run({ debug: false });
  window.ARENA_SHOW_BALANCE_SPLIT();
  assert.equal(split.style.display, '');
  // kanban #556: an OPEN federation by its load - 72 % is amber, "Filling up" (green under 70 %, red from 90 %)
  assert.match(split.textContent, /Federation aaaaaaaa…Filling up · load 72 %2,000 sat/);
  assert.match(split.textContent, /Federation bbbbbbbb…Offline \(halted\)When it is paid back is read from the chain …1,000 sat/);
  await new Promise((r) => setTimeout(r, 20));
  // since #1093 part 8 (c91f5a52f, the owner 2026-11-03) a claim is paid when it is made, from the window's opening (halt + 12 on testnet4's
  // short clocks) until 3 months after the halt - no wait for the window's end
  assert.match(split.textContent, /Paid back from block 157,076, in about 6 blocks \(~2 h\)\. Claims stay open until block 157,712\./, 'halt 157,064 + 12 on testnet4, tip 157,070, 20 min a block');
  assert.equal(flat(split).filter((n) => n.className === 'hl warn').length, 1, 'the 72 % one amber');
  assert.equal(flat(split).filter((n) => n.className === 'hl bad').length, 1);
  assert.doesNotMatch(split.textContent, /All federations/, 'no debug rows with the toggle off');
});

test('debug on: every federation with its capacity, and Deposit here opens the deposit fixed to that federation', async () => {
  const { split, window, opened } = run({ debug: true });
  window.ARENA_SHOW_BALANCE_SPLIT();
  assert.match(split.textContent, /All federations \(debug\) · 3/);
  assert.match(split.textContent, /Federation cccccccc…OPEN · load 10 %reserve 15,000 \/ cap 150,000 sat · room 135,000 sat/);
  const buttons = flat(split).filter((n) => n.className === 'dep-here');
  assert.equal(buttons.length, 3);
  buttons[2].listeners.click({ stopPropagation() {} });
  assert.equal(split.style.display, 'none', 'the popup closes for the deposit window');
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], 'deposit');
  assert.equal(opened[0][2].federation.federation, C, 'that exact federation');
  assert.equal(opened[0][2].federation.invite, 'fed1c');
});

test('the page wires it: the toggle in Advanced settings, and openMoney\'s deposit into a fixed federation', () => {
  // the switch is React's (kanban #564, arena-web SettingsCards DebugCard); the page keeps the choice
  assert.match(readFileSync(new URL('../../arena-web/src/arena/SettingsCards.jsx', import.meta.url), 'utf8'), /<input type="checkbox" id="arena-debug-feds" checked=\{this\.state\.on\}/);
  assert.match(HTML, /setItem\('arena\.debugFederations', v \? '1' : '0'\)/);
  assert.match(HTML, /if \(which === 'deposit' && opts\.federation && opts\.federation\.invite\) \{/);
  assert.match(HTML, /ARENACLIENT\.walletDepositOffer\(\{ federationId, invite: fixed\.invite,/);
});
