// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6937: what waits for the player's tap is said and pays nothing by itself; a closing federation empties each kept wallet into its own; the lobby uses only the login
// page's own addresses; a kept pocket is its own player's. The merge itself: page-combine-wallets.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as PL from '../src/page-lock.js';
import { joinFundingPlan } from '../src/page-lock.js';
import { readEcashTransfer, ecashTransferMsatInFlight, ecashIsFor } from '../src/ecash-transfer.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { startPocketLobby, pocketMode } from '../src/pocket-lobby.js';
import { LOGIN_ORIGINS, ourLogin, mountWalletFrame } from '../src/wallet-frame.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const F = 'aa'.repeat(32), G = 'bb'.repeat(32), OURS = LOGIN_ORIGINS[0], OTHER = 'https://login.example';
const storageOf = (o = {}) => { const m = new Map(Object.entries(o)); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const lifted = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b + to.length); };

test('sats that wait for the tap cover no round: the deposit is asked at the press, no merge is waited for', () => {
  const plan = (waiting) => joinFundingPlan({ parts: [{ federation: F, sats: 1300, merging: 1240, waiting }], roundFederation: F, needMsat: 100000n });
  assert.deepEqual([plan(1240).coveredBy, plan(1240).askEarly, plan(1240).mergeFirst], [null, true, []]);
  assert.equal(plan(0).coveredBy, 'merge', 'sats on their way into this wallet, as before');
});

test('the button names how much, from where and into which wallet; one tap moves, and a move that did not happen says so', async () => {
  const el = (tag) => ({ tag, children: [], textContent: '', className: '', append(...x) { this.children.push(...x); }, remove() { gone += 1; box = null; } });
  let gone = 0, box = null; const calls = [], line = { parentElement: { querySelector: () => box }, after: (b) => { box = b; } };
  const window = { ARENA_WALLET_BALANCE: { movable: 1240, waitingFrom: ['c3c3c3c3'], parts: [{ federation: F, waiting: 1240 }] }, ARENA_MOVE_IN: async (...a) => { calls.push(a); }, ARENA_MERGE_STATE: { [F.slice(0, 16)]: { state: 'stuck', why: 'the wallet did not open' } }, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: 'L' }) };
  const paint = new Function('window', 'document', 'sessionStorage', 'walletSeed', 'console', lifted('    let movingIn = false, moveInWhy', '\n    }\n') + 'return paintMoveIn;')(window, { getElementById: () => line, createElement: el }, { getItem: () => 'd4'.repeat(32) }, () => 'seed', { log() {} });
  paint(null); assert.equal(box.children[0].textContent, 'Move 1,240 sat from wallet c3c3c3c3 kept in this browser into this one (d4d4d4d4)'); assert.equal(calls.length, 0);
  await box.children[0].onclick(); assert.deepEqual(calls[0][0], [F]); assert.match(box.children[1].textContent, /^Nothing was moved: the wallet did not open/);
  window.ARENA_WALLET_BALANCE = { movable: 0, waitingFrom: [], parts: [] }; paint(null); assert.equal(gone, 1);
});

test('a closing federation: each kept wallet goes with its own key into its own, under its lock; one another tab holds is left', async () => {
  const P = ['11', '22', '33'].map((x) => x.repeat(32)), L = storageOf({ 'arena.seeds': JSON.stringify(P.map((hex) => ({ hex }))), [`arena.wallet.known.${F.slice(0, 16)}.${P[1].slice(0, 16)}`]: '9000' }), moved = [], window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: 'L' }) };
  const navigator = { locks: { request: async (n, _o, fn) => fn(n.endsWith(P[2].slice(0, 16)) ? null : {}) } }, ARENACLIENT = { toHex: (b) => b, fromHex: (h) => h, phraseWalletEntries: () => 3, evacuatePlayerWallet: async (o) => { moved.push([o.seed, o.from.federation, o.target.federation]); return { state: 'moved', moved: 9000n }; } };
  new Function('window', 'vault', 'navigator', 'ARENACLIENT', 'console', lifted('      const keptMoved = new Map();', '\n      };\n'))(window, () => L, navigator, ARENACLIENT, { log() {}, warn() {} });
  window.ARENA_POCKET = {}; await window.ARENA_EVACUATE_KEPT(F, { status: 'DRAINING', invite: 'i' }, { federation: G }, P[0]); assert.deepEqual(moved, [], 'in pocket mode a main phrase is the wallet frame\'s'); window.ARENA_POCKET = null;
  await window.ARENA_EVACUATE_KEPT(F, { status: 'DRAINING', invite: 'i' }, { federation: G }, P[0]);
  assert.deepEqual(moved, [[P[1], F, G]]); assert.equal(L.getItem(`arena.wallet.known.${G.slice(0, 16)}.${P[1].slice(0, 16)}`), '9000'); assert.equal(L.getItem(`arena.wallet.known.${F.slice(0, 16)}.${P[1].slice(0, 16)}`), null);
});

test('the wallet frame and the login addresses are the login page\'s own; any other kept from before is dropped at the load', () => {
  // kanban #5414: the addresses are named in the page's first script, the drop of the kept ones stays where it was - both as the page has them
  const src = lifted('    window.ARENA_OUR_LOGIN = function (u) {', '    };\n') + lifted('    (function () {\n      var S = window.ARENA_BROWSER_STORE(); if (!S) return;', '    })();\n');
  const load = (kept, hostname = 'seat1.example') => { const S = storageOf(kept); vm.runInNewContext(src, { window: { ARENA_BROWSER_STORE: () => S }, URL, location: { hostname }, String }); return [...S.m.keys()]; };
  const kept = (o) => ({ 'arena.wallet.frame': `${o}/wallet.html`, 'arena.wallet.login': `${o}/login.html`, 'arena.wallet.sealed': 'v1.x', 'arena.login.back': `${o}/login.html?net=testnet` });
  assert.equal(load(kept(OURS)).length, 4); assert.deepEqual(load(kept(OTHER)), []); assert.deepEqual(load({ ...kept(OURS), 'arena.wallet.frame': `${OTHER}/wallet.html` }), ['arena.login.back']);
  assert.deepEqual(load(kept('http://localhost:9000')), []); assert.equal(load(kept('http://localhost:9000'), 'localhost').length, 4, 'a devnet on this device');
  assert.ok(PAGE.includes(`return ['${LOGIN_ORIGINS.join("', '")}'].indexOf(x.origin)`), 'the page and wallet-frame.js name the same origins');
  assert.equal(ourLogin(`${OURS}.login.example/`), false); assert.equal(ourLogin(`${OURS}@login.example/`), false);
  const S = storageOf(kept(OTHER)), session = storageOf({ 'arena.player.seed.from': 'pocket' });
  assert.equal(mountWalletFrame({ doc: null, win: null, store: S }), null); assert.equal(pocketMode({ session, local: S }), false); assert.equal(pocketMode({ session, local: storageOf(kept(OURS)) }), true);
});

test('a kept pocket comes over by itself only to the player whose it was; one that names nobody does not', async () => {
  const A = '0a'.repeat(32), B = '0b'.repeat(32), me = '11'.repeat(32), mine = '22'.repeat(32), his = '33'.repeat(32), none = '44'.repeat(32), main = '55'.repeat(32);
  const local = storageOf({ 'arena.wallet.frame': `${OURS}/wallet.html`, 'arena.wallet.login': `${OURS}/login.html`, 'arena.seeds': JSON.stringify([{ hex: me, from: 'pocket' }, { hex: mine, from: 'pocket', player: A }, { hex: his, from: 'pocket', player: B }, { hex: none, from: 'pocket' }, { hex: main, from: 'imported', player: A }]) });
  const session = storageOf({ 'arena.player.seed': me, 'arena.player.seed.from': 'pocket' });
  const p = startPocketLobby({ win: {}, doc: {}, session, local, mount: () => ({ client: { hello: async () => ({ ok: true, player: A }), balance: async () => ({ ok: false }) }, state: { paired: true }, ready: Promise.resolve() }) });
  assert.equal(p.owns(mine), false, 'not before the wallet said who it is');
  await new Promise((r) => setTimeout(r, 30)); p.stop();
  assert.deepEqual([me, mine, mine.slice(0, 16), his, none, main, ''].map((x) => p.owns(x)), [true, true, true, false, false, false, false]);
  assert.equal(JSON.parse(local.getItem('arena.seeds'))[0].player, A, 'noted beside this tab\'s phrase');
});

test('#6938 another player signs in on the same tab: the pocket before is neither funded nor emptied for him, the tab takes a new one, and the old one stays its player\'s', async () => {
  const A = '0a'.repeat(32), B = '0b'.repeat(32), old = '11'.repeat(32); let reloads = 0; const asked = [];
  const local = storageOf({ 'arena.wallet.frame': `${OURS}/wallet.html`, 'arena.wallet.login': `${OURS}/login.html`, 'arena.seeds': JSON.stringify([{ hex: old, from: 'pocket', player: A }]) });
  const open = (player, session) => startPocketLobby({ win: { location: { reload: () => { reloads += 1; } } }, doc: {}, session, local, curveOf: () => { asked.push('pocket used'); return null; },
    mount: () => ({ client: { hello: async () => ({ ok: true, player }), balance: async () => ({ ok: false }) }, state: { paired: true }, ready: Promise.resolve() }) });
  const tab = () => storageOf({ 'arena.player.seed': old, 'arena.player.seed.from': 'pocket' }), session = tab(), p = open(B, session);
  const said = [await p.sweep({ haveMsat: 1n }), await p.fund({}), await p.key('00')]; p.stop();
  assert.deepEqual(said.map((r) => r.ok), [false, false, false]); assert.match(said[0].why, /another player signed in/); assert.deepEqual(asked, [], 'the wallet frame was asked for nothing'); assert.equal(reloads, 1);
  assert.match(session.getItem('arena.player.seed'), /^[0-9a-f]{64}$/); assert.notEqual(session.getItem('arena.player.seed'), old); assert.equal(session.getItem('arena.player.seed.from'), 'pocket');
  assert.deepEqual(JSON.parse(local.getItem('arena.seeds')).map((x) => [x.hex, x.from, x.player]), [[old, 'pocket', A], [session.getItem('arena.player.seed'), 'pocket', B]], 'the new one is kept with its player\'s name (kanban #8379)');
  const his = open(A, tab()); await assert.rejects(his.sweep({ haveMsat: 1n }), /curve is not loaded/, 'its own player: on as before'); his.stop(); assert.equal(reloads, 1);
});

// kanban #8261: a tab of the pocket `old` whose kept row is `row`, `player` signed in on it; fund, sweep and key each asked once. `asked` names what reached the wallet
async function askedOnTab(row, player) {
  const old = '11'.repeat(32), asked = []; let reloads = 0;
  const local = storageOf({ 'arena.wallet.frame': `${OURS}/wallet.html`, 'arena.wallet.login': `${OURS}/login.html`, 'arena.seeds': JSON.stringify([{ hex: old, from: 'pocket', ...row }]) });
  const session = storageOf({ 'arena.player.seed': old, 'arena.player.seed.from': 'pocket' });
  const p = startPocketLobby({ win: { location: { reload: () => { reloads += 1; } } }, doc: {}, session, local, curveOf: () => { asked.push('pocket used'); return null; },
    mount: () => ({ client: { hello: async () => ({ ok: true, player }), balance: async () => ({ ok: false }), key: async () => { asked.push('key'); return { ok: true }; } }, state: { paired: true }, ready: Promise.resolve() }) });
  const said = [];
  for (const ask of [() => p.sweep({ haveMsat: 1n }), () => p.fund({}), () => p.key('00')]) said.push(await ask().catch((e) => ({ ok: true, why: e.message })));
  p.stop();
  return { old, asked, reloads, said, seed: session.getItem('arena.player.seed'), from: session.getItem('arena.player.seed.from'), rows: JSON.parse(local.getItem('arena.seeds')) };
}

test('#8261 a pocket marked out and naming nobody, the next player signs in on its tab: neither funded nor emptied nor named for him, the tab takes a new one, the row stays out and nameless', async () => {
  const r = await askedOnTab({ out: 1 }, '0b'.repeat(32));
  assert.deepEqual(r.said.map((x) => x.ok), [false, false, false]); for (const x of r.said) assert.match(x.why, /another player signed in/);
  assert.deepEqual(r.asked, [], 'the wallet frame was asked for nothing'); assert.equal(r.reloads, 1);
  assert.match(r.seed, /^[0-9a-f]{64}$/); assert.notEqual(r.seed, r.old); assert.equal(r.from, 'pocket');
  assert.deepEqual(r.rows[0], { hex: r.old, from: 'pocket', out: 1 }); assert.deepEqual(r.rows.slice(1).map((x) => [x.hex, x.player]), [[r.seed, '0b'.repeat(32)]]);
});

test('#8261 control: a pocket naming nobody and not marked out is named and served as before', async () => {
  const B = '0b'.repeat(32), r = await askedOnTab({}, B);
  assert.match(r.said[0].why, /curve is not loaded/); assert.match(r.said[1].why, /curve is not loaded/); assert.equal(r.said[2].ok, true); assert.ok(r.asked.includes('key'));
  assert.equal(r.reloads, 0); assert.equal(r.seed, r.old);
  assert.deepEqual(r.rows, [{ hex: r.old, from: 'pocket', player: B }]);
});

// the page's sum (ARENA_SUM_BALANCES) over one browser's kept list, with the page's own ownPocket lines before it: this tab's phrase `me` holds 100 sat,
// each other phrase `x` has a remembered balance of x.sat
async function sumOf(kept, { owns, pending = [], me = '11'.repeat(32), asked = 0 }) {
  const L = {}; Object.defineProperties(L, { getItem: { value: (k) => (Object.prototype.hasOwnProperty.call(L, k) ? L[k] : null) }, setItem: { value: (k, v) => { L[k] = String(v); } }, removeItem: { value: (k) => { delete L[k]; } } });
  L.setItem('arena.seeds', JSON.stringify(kept.map(({ sat, ...x }) => x)));
  for (const x of kept) if (x.sat) L.setItem(`arena.wallet.known.${F.slice(0, 16)}.${x.hex.slice(0, 16)}`, String(x.sat * 1000));
  for (const [n, rec] of pending.entries()) L.setItem(`arena.ecash.pending.${F.slice(0, 16)}.${n}.x`, JSON.stringify({ ecash: `ecash:${n}`, fed: F, from: 'x', ...rec }));
  const window = { ARENA_WALLETS: new Map([[F, { balanceMsat: async () => '100000' }]]), ARENA_FED_LOADS: new Map(), ARENA_PHRASES_HELD_HERE: new Set(), ARENA_LOCK_WASM: async () => ({ default: async () => {} }), ARENA_MOVE_ASKED: asked };
  if (owns) window.ARENA_POCKET = { owns: (h) => owns.some((x) => x.slice(0, 16) === String(h).slice(0, 16)) };
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? me : k === 'arena.tab.id' ? 'tab' : null) };
  window.sessionStorage = sessionStorage;
  const ARENACLIENT = { ...PL, readEcashTransfer, ecashTransferMsatInFlight, ecashIsFor, fromHex, ledgerFederations: () => [F], seedRecovers: () => false, issuingMsat: async () => 0n };
  const src = lifted('      const ownPocket = ', '      function combineIn(').replace(/function combineIn\($/, '')
    + 'let summing = null;\n' + lifted('      window.ARENA_SUM_BALANCES = () => summing || (summing = (async () => {', '      })().finally(() => { summing = null; }));');
  new Function('window', 'ARENACLIENT', 'sessionStorage', 'walletSeed', 'vault', 'lastBalance', 'console', 'setTimeout', 'navigator', src)(
    window, ARENACLIENT, sessionStorage, () => new Uint8Array(32), () => L, () => {}, { log() {}, warn() {} }, () => 0, { locks: { query: async () => ({ held: [], pending: [] }) } });
  await window.ARENA_SUM_BALANCES();
  const b = window.ARENA_WALLET_BALANCE, part = b.parts.find((x) => x.federation.slice(0, 16) === F.slice(0, 16));
  return { sats: part.sats, merging: part.merging || 0, waiting: part.waiting || 0, movable: Number(b.movable || 0), from: [...(b.waitingFrom || [])].sort(), kept: Object.keys(L) };
}
const ME = '11'.repeat(32), MINE = '22'.repeat(32), HIS = '33'.repeat(32), NONE = '44'.repeat(32), PLAIN = '55'.repeat(32), A = '0a'.repeat(32), B = '0b'.repeat(32);
const meEntry = { hex: ME, from: 'pocket', player: A }, his = { hex: HIS, from: 'pocket', player: B, sat: 5000 }, none = { hex: NONE, from: 'pocket', sat: 700 };

test('#8238 a kept pocket of another player is neither shown nor offered, and neither is one that names nobody (kanban #8379)', async () => {
  const nothing = { sats: 100, merging: 0, waiting: 0, movable: 0, from: [] };
  const shown = async (...a) => { const { kept, ...r } = await sumOf(...a); return r; };
  assert.deepEqual(await shown([meEntry, his], { owns: [ME] }), nothing);
  assert.deepEqual(await shown([meEntry, his], { owns: [ME], asked: 1 }), nothing, 'while a tap runs too');
  assert.deepEqual(await shown([meEntry, his, none], { owns: [ME] }), nothing); assert.deepEqual(await shown([meEntry, his, none], {}), nothing, 'without the pocket module too');
  assert.ok((await sumOf([meEntry, his], { owns: [ME] })).kept.includes(`arena.wallet.known.${F.slice(0, 16)}.${HIS.slice(0, 16)}`), 'the noted balance stays kept');
  // no pocket module at all: an entry that names a player is not counted; a plain kept phrase is as before
  assert.deepEqual(await shown([{ hex: ME }, his, { hex: PLAIN, sat: 40 }], {}), { sats: 140, merging: 40, waiting: 40, movable: 40, from: ['55555555'] });
  // the player's own other pocket comes over by itself; before this tab's entry has its note it is not counted
  const mine = { hex: MINE, from: 'pocket', player: A, sat: 900 };
  assert.deepEqual(await shown([meEntry, mine], { owns: [ME, MINE] }), { sats: 1000, merging: 900, waiting: 0, movable: 0, from: [] });
  assert.deepEqual(await shown([{ hex: ME, from: 'pocket' }, mine], { owns: [] }), nothing);
});

test('#8238 a kept string that another player\'s pocket sent is not shown either; one made for this wallet is', async () => {
  const rec = (o) => ({ msat: '3000000', fromKey: HIS.slice(0, 16), to: PLAIN.slice(0, 16), at: 1, ...o });
  const shown = async (o) => { const { sats, movable } = await sumOf([meEntry, { ...his, sat: 0 }], { owns: [ME], pending: [rec(o)] }); return [sats, movable]; };
  assert.deepEqual(await shown({}), [100, 0]);
  assert.deepEqual(await shown({ to: ME.slice(0, 16) }), [3100, 0]);
});
