// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BAR OF THE PAGE THAT SETS UP THE GUARD AT SIGN-IN (kanban #6259): it moves with what is done - the guard registered and active, the signed list
// taken and the wallet kept - creeps between two without reaching the next, and is gone on a refusal, a stop or a log out. The page's own script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { LOGIN, searchOf, FROM_LOGIN, BROWSER } from './from-login-page.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const SCRIPT = /<script>([\s\S]*?)<\/script>/.exec(HTML)[1];
const SELF = 'ab'.repeat(32);
const handover = (o = {}) => '#arena-handover=' + encodeURIComponent(JSON.stringify({ list: 'l', selfHash: SELF, seed: 'cd'.repeat(32), nodes: [], ...o }));
const settle = () => new Promise((r) => setTimeout(r, 20));

function page({ hash = handover(), worker = true, framed = false } = {}) {
  const attrs = {}, replaced = [], posted = [];
  const bar = { hidden: false, setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k] ?? null };
  const state = { textContent: 'Opening your lobby…', className: '', appendChild() {} };
  let active, answer;
  const ready = new Promise((r) => { active = r; });
  const reg = { update: async () => {}, active: { postMessage: (m, [port]) => { answer = (said) => port.postMessage(said); } } };
  class MC { constructor() { this.port1 = {}; this.port2 = { postMessage: (d) => this.port1.onmessage({ data: d }) }; } }
  const win = { addEventListener() {} };
  const ctx = {
    ...BROWSER, window: win, document: { ...FROM_LOGIN, getElementById: (id) => ({ bar, state })[id] || null, createElement: () => ({}) }, MessageChannel: MC, JSON, decodeURIComponent, Array, String,
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; },
    navigator: worker ? { serviceWorker: { register: async () => reg, ready } } : {}, caches: { delete: async () => true },
    location: { hash, search: searchOf(hash), pathname: '/site/verify-sw.html', replace: (u) => replaced.push(u) }, history: { replaceState() {} },
    sessionStorage: { setItem() {}, getItem: () => null, removeItem() {} }, localStorage: { setItem() {}, getItem: () => null, removeItem() {} },
  };
  win.parent = framed ? { postMessage: (m) => posted.push(m) } : win; ctx.window = win;
  vm.runInNewContext(SCRIPT, ctx);
  return { bar, state, attrs, replaced, posted, active: () => active(reg), answer: (said) => answer(said) };
}

test('#6259 the bar stands in the first HTML as a progress bar, creeps short of the next step, and not at all under reduced motion', () => {
  assert.match(HTML, /<div class="bar" id="bar" role="progressbar" aria-label="[^"]+" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i><\/i><\/div>/);
  const to = (at) => Number(new RegExp(`@keyframes at${at}\\{to\\{width:(\\d+)%`).exec(HTML)[1]);
  assert.ok(to(0) < 40 && to(40) < 80 && to(80) < 100, 'a creep never reaches the next step');
  assert.match(HTML, /@media \(prefers-reduced-motion:reduce\)\{\.bar i\{animation:none!important\}\}/);
  assert.doesNotMatch(HTML, /transition:width/);
});

test('#6259 it moves only with what happened: the guard active, then the list taken and the lobby opened; it goes with the page', async () => {
  const p = page();
  await settle();
  assert.equal(p.attrs['data-at'], undefined, 'nothing done yet');
  p.active(); await settle();
  assert.deepEqual([p.attrs['data-at'], p.attrs['aria-valuenow'], p.bar.hidden], ['40', '40', false]);
  p.answer({ t: 'arena-sw-ready', selfHash: SELF }); await settle();
  assert.deepEqual([p.attrs['data-at'], p.attrs['aria-valuenow'], p.bar.hidden], ['80', '80', false]);
  assert.deepEqual(p.replaced, ['./']);
});

test('#6259 gone on a stop, its words stay', async () => {
  for (const p of [page({ worker: false }), page({ hash: handover({ seed: 'x' }) })]) {
    await settle();
    assert.equal(p.bar.hidden, true);
    assert.match(p.state.textContent, /^Stopped: /); assert.equal(p.state.className, 'bad');
  }
});

test('#6259 gone on a log out, and in the framed registrar once it is ready', async () => {
  const out = page({ hash: '#arena-logout=' + encodeURIComponent(`${LOGIN}/x`) });
  assert.equal(out.bar.hidden, true); assert.equal(out.state.textContent, 'Logged out on this node.');
  const reg = page({ hash: '', framed: true });
  await settle();
  assert.equal(reg.bar.hidden, false);
  reg.active(); await settle();
  assert.equal(reg.bar.hidden, true);
  assert.deepEqual(reg.posted.map((m) => m.t), ['arena-sw-registrar-ready']);
});
