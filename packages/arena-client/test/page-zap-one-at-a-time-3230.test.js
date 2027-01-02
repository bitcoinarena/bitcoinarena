// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// kanban #3230 (feedback #305): the page's zap box, run against stubs - a zap still paying while the dialog is opened for another player
test('a zap still paying keeps its dialog: no second send, no stale result in the next player dialog', async () => {
const html = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const a = html.indexOf('      let job = null, choice = CHOICES[0], busy = false;');
const b = html.indexOf("      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box.classList.contains('show')) close(); });", a);
const body = html.slice(a, b);
const rel = []; const release = () => rel.forEach((f) => f()); const sends = [];
const ARENACLIENT = { zapSatLine: (m) => String(m / 1000n) + ' sat', fromHex: (h) => h,
  zapPlayer: (o) => { sends.push(o.player); return new Promise((r) => { rel.push(() => r({ ok: false, why: "no federation of your wallet holds 21 sat" })); }); } };
const v = {}; const box = { classList: { add() {}, remove() {}, contains: () => true }, addEventListener() {} };
const set = (o) => Object.assign(v, o), say = (t, k = '') => set({ st: t, stKind: k }), paint = () => {};
const CHOICES = [21000n]; const window = { ARENA_MONEY_OUT: (run) => run() };
const itemsKey = () => ({ pubkey: 'k', sign() {} }), donateWallets = async () => [{ msat: 10n ** 9n, c: {}, fid: 'f' }], vault = () => ({}), zapSeats = () => [], nwcUri = () => '';
const f = new Function('ARENACLIENT', 'v', 'box', 'set', 'say', 'paint', 'CHOICES', 'window', 'itemsKey', 'donateWallets', 'vault', 'zapSeats', 'nwcUri', 'RELAYS', 'sign', 'sessionStorage',
  body + '\nreturn { open, send };');
const z = f(ARENACLIENT, v, box, set, say, paint, CHOICES, window, itemsKey, donateWallets, vault, zapSeats, nwcUri, [], null, { getItem: () => null });
await z.open({ recipient: 'aa', name: 'Alice' });
const first = z.send();
await new Promise((r) => setTimeout(r, 10));
await z.open({ recipient: 'bb', name: 'Bob' });
const second = z.send(); await new Promise((r) => setTimeout(r, 10));
release(); await first; await second; await new Promise((r) => setTimeout(r, 10));
assert.equal(sends.length, 1);
assert.ok(!/Bob/.test(v.to || '') || !/Not sent/.test(v.st || ''), 'the first zap result landed in the next dialog');
});

// kanban #8261: a zap and a tip paid from the tab's pocket, the page's own functions against stubs
const PAGE = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const slice = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b); };
// frame: the page runs with the wallet frame module; check: it has the pocket check, which answers `mine`
// from: where the tab's seed came from ('pocket': a pocket tab)
const tabStore = ({ from = null }) => ({ getItem: (k) => (k === 'arena.player.seed.from' ? from : null) });
function pocketWindow(seen, { frame = true, check = true, mine }) {
  const window = { ARENA_MONEY_OUT: (run) => run() };
  if (frame) window.ARENA_POCKET = {};
  if (check) window.ARENA_POCKET_MINE = async (...a) => { seen.asked.push(a); return mine; };
  return window;
}
function zapWorld(opts) {
  const seen = { asked: [], paid: [] }, v = {};
  const stubs = { v, box: { classList: { add() {}, remove() {}, contains: () => true }, addEventListener() {} }, set: (o) => Object.assign(v, o),
    say: (t, k = '') => Object.assign(v, { st: t, stKind: k }), paint() {}, CHOICES: [21000n], window: pocketWindow(seen, opts), sessionStorage: tabStore(opts),
    ARENACLIENT: { zapSatLine: (m) => String(m / 1000n) + ' sat', fromHex: (h) => h, zapPlayer: async (o) => { seen.paid.push(o.player); return { ok: true, txid: 'tx' }; } },
    itemsKey: () => ({ pubkey: 'k', sign() {} }), donateWallets: async () => [{ msat: 10n ** 9n, c: {}, fid: 'f' }], vault: () => ({}), zapSeats: () => [], nwcUri: () => '', RELAYS: [], sign: null };
  const z = new Function(...Object.keys(stubs), slice('      let job = null, choice = CHOICES[0], busy = false;', "      document.addEventListener('keydown'") + '\nreturn { open, send };')(...Object.values(stubs));
  const zap = async () => { await z.open({ recipient: 'aa', name: 'Alice' }); await z.send(); };
  return { seen, v, zap };
}
function tipWorld({ nwc = '', ...opts }) {
  const seen = { asked: [], paid: [] };
  const window = Object.assign(pocketWindow(seen, opts), { ARENA_TRACK() {}, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
    ARENA_NOSTR_LOAD: async () => ({ nwcPay: async () => { seen.paid.push('nwc'); return { preimage: 'n' }; } }) });
  const stubs = { window, sessionStorage: tabStore(opts), nwcUri: () => nwc, moneyContext: () => ({ ok: true, round: {}, invite: 'i', seed: 's', gateways: [] }), vault: () => ({}), paintHistory() {},
    ARENACLIENT: { invoiceAmountMsat: () => ({ ok: true, msat: 21000n }), withdrawPlayerWallet: async () => { seen.paid.push('pocket'); return { ok: true, preimage: 'p' }; } } };
  const pay = new Function(...Object.keys(stubs), slice('      async function pay(invoice) {', '      let job = null') + '\nreturn pay;')(...Object.values(stubs));
  return { seen, pay };
}
const NO = { ok: false, why: 'the wallet is not connected yet' }, REFUSED = 'nothing was paid now: the wallet is not connected yet';

test('#8261 zap: the tab\'s pocket check says no: nothing is paid and the words say so', async () => {
  const w = zapWorld({ mine: NO });
  await w.zap();
  assert.deepEqual(w.seen.paid, [], 'nothing paid');
  assert.equal(w.seen.asked.length, 1, 'asked once');
  assert.equal(w.v.st, 'Not sent: ' + REFUSED);
});

test('#8261 zap: the tab\'s pocket check says yes: paid as before, asked once', async () => {
  const w = zapWorld({ mine: { ok: true } });
  await w.zap();
  assert.deepEqual([w.seen.paid, w.seen.asked], [['aa'], [[15000, 15000]]]);
});

test('#8261 tip: the tab\'s pocket check says no: nothing is paid and the words say so', async () => {
  const w = tipWorld({ mine: NO });
  const got = await w.pay('lnbc1');
  assert.deepEqual(w.seen.paid, [], 'nothing paid');
  assert.equal(w.seen.asked.length, 1, 'asked once');
  assert.deepEqual(got, { ok: false, why: REFUSED });
});

test('#8261 tip: the tab\'s pocket check says yes: paid as before, asked once', async () => {
  const w = tipWorld({ mine: { ok: true } });
  assert.equal((await w.pay('lnbc1')).by, 'your player wallet');
  assert.deepEqual([w.seen.paid, w.seen.asked], [['pocket'], [[15000, 15000]]]);
});

test('#8261 tip: a connected outside wallet pays without the check being asked', async () => {
  const w = tipWorld({ nwc: 'nostr+walletconnect://x', mine: NO });
  assert.equal((await w.pay('lnbc1')).by, 'your connected wallet');
  assert.deepEqual([w.seen.paid, w.seen.asked], [['nwc'], []]);
});

test('#8261 wallet frame module there, pocket check missing: zap and tip are refused', async () => {
  const z = zapWorld({ check: false }), t = tipWorld({ check: false });
  await z.zap();
  const got = await t.pay('lnbc1');
  assert.deepEqual([z.seen.paid, t.seen.paid], [[], []], 'nothing paid');
  assert.equal(z.v.st, 'Not sent: nothing was paid now: this page cannot ask whose pocket this is');
  assert.deepEqual(got, { ok: false, why: 'nothing was paid now: this page cannot ask whose pocket this is' });
});

test('#8261 a pocket tab without the wallet frame module: the check is asked, zap and tip are refused', async () => {
  const why = 'the wallet is not connected here: sign in again', tab = { frame: false, from: 'pocket', mine: { ok: false, why } };
  const z = zapWorld(tab), t = tipWorld(tab);
  await z.zap();
  const got = await t.pay('lnbc1');
  assert.deepEqual([z.seen.paid, t.seen.paid], [[], []], 'nothing paid');
  assert.deepEqual([z.seen.asked.length, t.seen.asked.length], [1, 1], 'asked once each');
  assert.equal(z.v.st, 'Not sent: nothing was paid now: ' + why);
  assert.deepEqual(got, { ok: false, why: 'nothing was paid now: ' + why });
});
