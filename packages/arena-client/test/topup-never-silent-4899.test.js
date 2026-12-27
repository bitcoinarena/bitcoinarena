// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4899 (the owner 2026-12-14 ~08:40Z, a phone, seat3's lobby at 0 sat, UI 2026.2.0-rc.5: "Wenn ich auf Get 300 sats klicke passiert nix"). Measured in
// WebKit (iPhone 13) on seat3's games screen: ARENA_SHOW_NOTICE drew its box inside #boot, under the games screen (elementFromPoint at its middle: the screen's
// H2), so every refusal of the foot's "Get 300 sats" was said where nobody sees it; and the button was disabled while a top-up ran or its window was open, so
// a tap on it reached nothing at all. Here the page's own two blocks run against a small DOM: every tap opens a window or says why not, on top of the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = html.indexOf(from); const b = html.indexOf(to, a); assert.ok(a > 0 && b > a, `the page holds ${from}`); return html.slice(a, b); };
const noticeSrc = cut('window.ARENA_SHOW_NOTICE = (', "    // WHAT SETTINGS' DEPOSIT AND WITHDRAW WORK ON");
const placeSrc = cut('    function depositPlace() {', '    function depositWait(');   // the notice asks it where to stand (kanban #6058)
const topupSrc = cut('    // GET 300 SATS AT THE FOOT', '    // MOVE OPENS ITS WINDOW');

class El {
  constructor(tag, id = '') { this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.parentElement = null; this.className = ''; this.attrs = {};
    this.listeners = {}; this._text = ''; this.disabled = false; this.style = {};
    const self = this; this.classList = { contains: (c) => self.className.split(/\s+/).includes(c),
      toggle: (c, on) => { const has = self.classList.contains(c); if (on === undefined ? !has : on) { if (!has) self.className = (self.className + ' ' + c).trim(); } else self.className = self.className.split(/\s+/).filter((x) => x !== c).join(' '); } }; }
  appendChild(c) { if (c.parentElement) c.parentElement.children = c.parentElement.children.filter((x) => x !== c); c.parentElement = this; this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  set textContent(t) { this._text = String(t); for (const c of this.children) c.parentElement = null; this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  click() { if (this.disabled) return []; return (this.listeners.click || []).map((f) => f()); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelector(sel) { const k = sel.replace(/^\./, ''); return this.all().find((e) => e.className.split(/\s+/).includes(k)) || null; }
  contains(e) { for (let x = e; x; x = x.parentElement) if (x === this) return true; return false; }
  scrollIntoView() { this.scrolled = (this.scrolled || 0) + 1; }
}

function page({ seed = 'ab'.repeat(32), openMoney } = {}) {
  const body = new El('body'), boot = new El('div', 'boot'), dep = new El('div', 'arena-deposit'), btn = new El('button', 'arena-foot-topup'), why = new El('div', 'arena-money-why');
  body.appendChild(boot); boot.appendChild(dep); body.appendChild(btn); body.appendChild(why);
  const byId = { boot, 'arena-deposit': dep, 'arena-foot-topup': btn, 'arena-money-why': why };
  const timers = [];
  const store = new Map(seed ? [['arena.player.seed', seed]] : []);
  const window = { ARENA_FAUCET_URL: 'https://faucet.example/player', ARENA_START_PENDING: () => false, ARENA_TRACK: () => {}, ArenaText: { say: (el, t) => { el._text = t || ''; } } };
  const ctx = { window, document: { body, getElementById: (id) => byId[id] || null, createElement: (t) => new El(t) },
    sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null) }, ARENACLIENT: { FAUCET_GRANTS: { topup: { sats: 300 } } },
    openMoney: (...a) => openMoney(...a, { dep, body, byId }), setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, setInterval: () => 0, Promise, console };
  vm.createContext(ctx);
  vm.runInContext(placeSrc, ctx);
  vm.runInContext(noticeSrc, ctx);
  vm.runInContext(topupSrc, ctx);
  const shown = () => { const box = dep.querySelector('.dep-notice'); return box && body.contains(dep) && dep.parentElement === body ? box.textContent : null; };
  return { body, boot, dep, btn, window, timers, shown, tick: () => new Promise((r) => setImmediate(r)) };
}

test('kanban #4899: a notice is drawn on top of the page, out of #boot (it sat under the games screen)', () => {
  const p = page({ openMoney: async () => ({ ok: true }) });
  assert.equal(p.dep.parentElement, p.boot, 'the deposit box starts inside #boot, as on the games screen');
  p.window.ARENA_SHOW_NOTICE('Test sats', 'probe');
  assert.equal(p.dep.parentElement, p.body, 'the notice is a child of the page itself');
  assert.match(p.shown(), /probe/);
});

test('kanban #4899: a refusal of the wallet is said on top of the page, in its own words', async () => {
  const p = page({ openMoney: async () => ({ ok: false, why: 'No federation is named yet. Try again in a moment.' }) });
  await p.btn.click()[0];
  assert.match(p.shown() || '', /No federation is named yet/);
  assert.equal(p.btn.disabled, false);
});

test('kanban #4899: a tap with no wallet in the tab says to sign in, with the login page as a link', async () => {
  const p = page({ seed: null, openMoney: async () => { throw new Error('not asked without a wallet'); } });
  const r = p.btn.click(); assert.equal(r.length, 1, 'the tap reaches the page'); await r[0];
  assert.match(p.shown() || '', /Sign in first/);
  const a = p.dep.all().find((e) => e.tagName === 'A');
  assert.ok(a && /^https:\/\/arena-verify\.github\.io\/login\.html/.test(a.href), 'a link to the login page');
});

test('kanban #4899: a second tap while the top-up runs is answered, never swallowed by a disabled button', async () => {
  let release; const p = page({ openMoney: () => new Promise((r) => { release = r; }) });
  p.btn.click(); await p.tick();
  assert.equal(p.btn.disabled, false, 'the button is never disabled - a disabled button takes no tap');
  assert.equal(p.btn.getAttribute('aria-disabled'), 'true', 'it only looks resting');
  const r = p.btn.click(); assert.equal(r.length, 1); await r[0];
  assert.match(p.shown() || '', /already being asked/);
  release({ ok: true });
});

test('kanban #4899: a wallet that never opens is said after 60 s, and the button takes the next tap', async () => {
  let calls = 0; const p = page({ openMoney: () => { calls++; return new Promise(() => {}); } });
  const first = p.btn.click()[0]; await p.tick();
  const t = p.timers.find((x) => x.ms === 60000); assert.ok(t, 'a 60 s guard is set'); t.f(); await first;
  assert.match(p.shown() || '', /has not opened within 60 s/);
  p.btn.click(); await p.tick();
  assert.equal(calls, 2, 'the next tap asks again');
});

test('kanban #4899: a tap while its deposit window is open brings that window forward', async () => {
  const p = page({ openMoney: async (w, say, o, { dep }) => { dep._deposit = { unmount() {} }; dep.className = 'deposit-modal'; return { ok: true }; } });
  let fronted = 0; p.window.ARENA_FRONT_DEPOSIT = () => { fronted++; };
  await p.btn.click()[0];
  await p.btn.click()[0];
  assert.equal(fronted, 1, 'the open window is shown again');
  assert.equal(p.dep.querySelector('.dep-notice'), null, 'no notice over the open window');
});
