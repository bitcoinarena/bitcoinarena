// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6058: the deposit window's place is written inside the loading screen; a game's lobby takes that screen away. Deposit and Play with 0 sat then
// showed no window and no word. Run with the page's own functions over a small document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const part = (from, to) => { const i = PAGE.indexOf(from); return i < 0 ? '' : PAGE.slice(i, PAGE.indexOf(to, i)); };
const CODE = part('    function depositPlace() {', '    function depositWait(') + part('    function depositWait(title, line) {', '    // THE DEPOSIT WINDOW (kanban #564') + part('    function showDepositOffer(offer, {', '    window.ARENA_SHOW_DEPOSIT = showDepositOffer;');

function page({ placed }) {
  const mk = (id = '') => ({ id, kids: [], parentElement: null, style: {}, dataset: {}, className: '', classList: { contains: () => false }, set textContent(v) { this.kids = []; }, appendChild(k) { if (k.parentElement) k.parentElement.kids = k.parentElement.kids.filter((x) => x !== k); this.kids.push(k); k.parentElement = this; return k; } });
  const body = mk('body'), find = (n, id) => (n.id === id ? n : n.kids.map((k) => find(k, id)).find(Boolean) || null);
  if (placed) body.appendChild(mk('arena-deposit'));
  const shown = [], store = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = { document: { body, getElementById: (id) => find(body, id), createElement: () => mk() }, sessionStorage: store, location: { search: '' }, paintMoney() {}, depositWhyLine: '', ARENACLIENT: {}, BigInt, Number, String,
    window: { ARENA_BROWSER_STORE: () => store, ArenaDeposit: { wait: (h, o) => { shown.push(['wait', o.title]); return { say() {}, unmount() {} }; }, open: (h, o) => { shown.push(['open', o.title]); return { unmount() {} }; } } } };
  vm.createContext(ctx); vm.runInContext(CODE + ';this.wait = depositWait; this.show = showDepositOffer;', ctx);
  return { ctx, shown, places: () => body.kids.filter((k) => k.id === 'arena-deposit') };
}
for (const placed of [true, false]) test(`the window comes with its place ${placed ? 'there' : 'gone with the loading screen'}: the wait at once, then the invoice, in one place`, () => {
  const p = page({ placed });
  assert.ok(p.ctx.wait('Deposit into your player wallet', 'Opening your wallet'), 'Deposit answered nothing');
  p.ctx.show({ restMsat: null }, { title: 'Deposit' });
  assert.deepEqual(p.shown, [['wait', 'Deposit into your player wallet'], ['open', 'Deposit']]); assert.equal(p.places().length, 1); assert.equal(p.places()[0].kids.length, 1);
});
