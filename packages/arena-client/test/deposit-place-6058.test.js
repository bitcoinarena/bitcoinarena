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
    window: { ARENA_BROWSER_STORE: () => store, ArenaDeposit: { wait: (h, o) => { shown.push(['wait', o.title]); ctx.shut = o.onClose; return { say() {}, unmount() {} }; }, open: (h, o) => { shown.push(['open', o.title]); return { unmount() {} }; } } } };
  vm.createContext(ctx); vm.runInContext(CODE + ';this.wait = depositWait; this.show = showDepositOffer;', ctx);
  return { ctx, shown, places: () => body.kids.filter((k) => k.id === 'arena-deposit') };
}
for (const placed of [true, false]) test(`the window comes with its place ${placed ? 'there' : 'gone with the loading screen'}: the wait at once, then the invoice, in one place`, () => {
  const p = page({ placed });
  assert.ok(p.ctx.wait('Deposit into your player wallet', 'Opening your wallet'), 'Deposit answered nothing');
  p.ctx.show({ restMsat: null }, { title: 'Deposit' });
  assert.deepEqual(p.shown, [['wait', 'Deposit into your player wallet'], ['open', 'Deposit']]); assert.equal(p.places().length, 1); assert.equal(p.places()[0].kids.length, 1);
});

test('#6131: with records under the name not read, the window gets the notice until the player says it is his wallet', () => {
  const id = '0123456789abcdef';
  const offerWith = (kept, { full = false } = {}) => {
    const p = page({ placed: true }), m = new Map(Object.entries(kept)), opened = [], out = [];
    p.ctx.window.ARENA_BROWSER_STORE = () => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { if (full) throw new Error('full'); m.set(k, v); }, removeItem: (k) => m.delete(k) });
    p.ctx.window.ARENA_LOG_OUT = () => out.push('out');
    p.ctx.window.ArenaDeposit.open = (h, o) => { opened.push(o); return { unmount() {} }; };
    p.ctx.show({ restMsat: null }, { title: 'Deposit' });
    return { notice: opened[0].notice, m, out };
  };
  const r = offerWith({ 'arena.wallet.unread': id });
  assert.equal(r.notice.text, 'Some records under this name could not be read. If this is not your balance, sign in with your words.');
  r.notice.onWords();
  assert.deepEqual(r.out, ['out']);
  assert.equal(r.m.has(`arena.wallet.own.${id}`), false);
  r.notice.onMine();
  assert.equal(r.m.get(`arena.wallet.own.${id}`), '1');
  assert.equal(offerWith(Object.fromEntries(r.m)).notice, null);
  assert.equal(offerWith({}).notice, null);
  assert.equal(offerWith({ 'arena.wallet.unread': id, 'arena.wallet.own.ffffffffffffffff': '1' }).notice.text, r.notice.text);
  assert.doesNotThrow(() => offerWith({ 'arena.wallet.unread': id }, { full: true }).notice.onMine());
});

// kanban #7016: an older wallet takes minutes to open. The player closed the box he waited in, and the deposit window came up again when the wallet was there.
// The page's own openMoney over its own window functions; the offer is held open by hand
const OPEN = part('    function openMoney(which, say', '\n    }\n') + '\n    }\n';
function tapped() {
  const p = page({ placed: true }), offers = [], said = [], c = p.ctx;
  c.vault = () => ({}); c.donationBps = () => 0; c.paintHistory = () => {}; c.openWithdraw = () => {};
  c.moneyContext = () => ({ ok: true, round: {}, invite: 'fed1', seed: new Uint8Array(32), roundIdHex: 'aa', roundStake: 1n, gateways: [] });
  Object.assign(c.window, { ArenaText: { say() {} }, ARENA_TRACK() {}, ARENA_MONEY_ALERT: { room: () => true, needRoom() {} }, sessionStorage: {}, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: 'LC' }) });
  c.ARENACLIENT = { depositDonationMsat: () => 0n, settingsDepositOffer: () => new Promise((ok, no) => offers.push({ ok: () => ok({ restMsat: null }), no })) };
  vm.runInContext(OPEN + ';this.openMoney = openMoney;', c);
  return { ...p, offers, said, tap: () => c.openMoney('deposit', (t) => said.push(t)), close: () => c.shut(), settle: () => new Promise((r) => setTimeout(r, 5)) };
}
test('#7016 a box that was closed stays closed: the invoice made later opens no window, and the tap is answered at once', async () => {
  const p = tapped(); const r = p.tap(); await p.settle(); assert.equal(p.offers.length, 1, 'the wallet was asked');
  p.close(); assert.equal((await r).closed, true, 'the tap waited for the wallet'); assert.equal(p.said.at(-1), '');
  p.offers[0].ok(); await p.settle();
  assert.deepEqual(p.shown.map((x) => x[0]), ['wait']);
});
test('#7016 closed and tapped again: one window, the second tap\'s, whichever invoice comes first', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const p = tapped(); p.tap(); await p.settle(); p.close(); p.tap(); await p.settle(); assert.equal(p.offers.length, 2);
    for (const i of order) { p.offers[i].ok(); await p.settle(); }
    assert.deepEqual(p.shown.map((x) => x[0]), ['wait', 'wait', 'open']);
  }
});
test('#7016 a box left open gets its invoice as before', async () => {
  const p = tapped(); const r = p.tap(); await p.settle(); p.offers[0].ok();
  assert.deepEqual({ ...(await r) }, { ok: true }); assert.deepEqual(p.shown.map((x) => x[0]), ['wait', 'open']);
});
