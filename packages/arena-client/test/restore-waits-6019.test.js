// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A WALLET BEING RESTORED IS WAITED FOR AS LONG AS IT READS ON (kanban #6019, four play tests 2026-12-21: "the federation did not open the player
// wallet in 180 s" while its recovery was still reading; 183 MB take about 220 s at 830 KB/s). The page reads the progress from the checkpoint row
// the lock client writes after every slice; meanwhile the lobby says how far it is, and no stake or order is started - nor finished later, once "no"
// was said (#5979).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as LOCK from '../src/page-lock.js';

const { openPlayerWallet, markSeedRecover } = LOCK;
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const toHex = (b) => Buffer.from(b).toString('hex');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TOTAL = 1626251;
const big = (n) => (n < 0xfd ? n.toString(16).padStart(2, '0') : n <= 0xffff ? 'fd' + n.toString(16).padStart(4, '0') : 'fe' + n.toString(16).padStart(8, '0'));
const slice = (st, done) => st.put('ff0221', big(done) + big(TOTAL) + '0000');   // next item, total, no notes found, no nonces
function tab() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
/** A recovery that reads `n` slices, one each `everyMs`, then opens (`ends`) or goes quiet. */
const reader = ({ n, everyMs, ends = true, noise = false }) => ({ join: async () => { throw new Error('not a join'); },
  recover: async (i, f, s, st) => {
    st.put('2f', 'c0'); st.put('31', '00');   // the client's config and state, before the first slice
    slice(st, 0);
    for (let k = 1; k <= n; k++) { await wait(everyMs); slice(st, k * 10000); }
    if (!ends) { if (noise) for (let k = 0; k < 40; k++) { await wait(20); st.put('3aff000663' + big(k), '01'); } return new Promise(() => {}); }
    return { balanceMsat: async () => 0n };
  } });
const seedOf = (b) => new Uint8Array(32).fill(b);
const open = (LC, L, fed, seed, joinWaitMs, steps = []) => openPlayerWallet({ federationId: seedOf(fed), invite: INVITE, seed, LockClient: LC, storage: L, joinWaitMs, onStep: (s) => steps.push(s) });

test('#6019 the checkpoint row of the shipped lock client is read: next item and total, nothing else', () => {
  assert.equal(typeof LOCK.recoveryCheckpoint, 'function', 'the client reads no progress');
  assert.deepEqual(LOCK.recoveryCheckpoint('ff0221', '00fe0018d08b0000'), { done: 0, total: TOTAL });
  assert.deepEqual(LOCK.recoveryCheckpoint('ff0221', 'fd2710fe0018d08b0000'), { done: 10000, total: TOTAL });
  assert.deepEqual(LOCK.recoveryCheckpoint('ff0221', 'fe00011170fe0018d08b0000'), { done: 70000, total: TOTAL });
  for (const [k, v] of [['ff0220aa', '00'], ['4002', '0000'], ['3aff000663', '01'], ['ff0221', 'fd27'], ['ff0221', '']]) assert.equal(LOCK.recoveryCheckpoint(k, v), null, k);
});

test('#6019 a recovery that takes four times the wait opens the wallet, its progress said', async () => {
  const L = tab(), seed = seedOf(0x11), steps = []; markSeedRecover(L, toHex(seed));
  const p = open(reader({ n: 12, everyMs: 60 }), L, 0x21, seed, 180, steps);
  await wait(300);
  const now = LOCK.recoveryNow && LOCK.recoveryNow(), r = LOCK.walletRestoring && LOCK.walletRestoring(L, seed, seedOf(0x21));
  assert.ok(await p, 'the wallet opened');
  assert.ok(now && now.done >= 20000 && now.total === TOTAL, 'the page can say how far it is');
  assert.equal(r.running, true);
  assert.equal(LOCK.walletRestoring(L, seed, seedOf(0x21)), null, 'open: nothing left to restore');
  assert.equal(LOCK.recoveryNow(), null);
  assert.ok(steps.some((s) => /being recovered from the federation: \d+ % read/.test(s)));
});

test('#6019 a real standstill still ends the wait: that long after the last slice, and other rows are no progress', async () => {
  const L = tab(), seed = seedOf(0x12); markSeedRecover(L, toHex(seed));
  const t0 = Date.now();
  await assert.rejects(open(reader({ n: 5, everyMs: 60, ends: false, noise: true }), L, 0x22, seed, 200), /did not open the player wallet in 0 s - press PLAY again/);
  const ms = Date.now() - t0;
  assert.ok(ms >= 480 && ms < 1000, `cut after ${ms} ms: 5 slices of 60 ms, then 200 ms of nothing`);
  assert.ok(LOCK.walletRestoring(L, seed, seedOf(0x22)), 'still to be restored: no stake is started on it');
});

test('#6019 a second federation\'s recovery waits for its turn as long as the first reads on', async () => {
  const L = tab(), seed = seedOf(0x13); markSeedRecover(L, toHex(seed));
  // (the standstill of the test before holds the turn: a module of its own)
  const M = await import('../src/page-lock.js?turn-6019');
  const go = (LC, fed) => M.openPlayerWallet({ federationId: seedOf(fed), invite: INVITE, seed, LockClient: LC, storage: L, joinWaitMs: 180 });
  const got = await Promise.allSettled([go(reader({ n: 8, everyMs: 60 }), 0x23), go(reader({ n: 2, everyMs: 60 }), 0x24)]);
  assert.deepEqual(got.map((x) => x.status), ['fulfilled', 'fulfilled'], got.map((x) => x.reason && x.reason.message).join(' / '));
});

// ---- the page
const G = 'ef'.repeat(32), R = 'cd'.repeat(32), B = '33'.repeat(32);
const WORDS = 'Your wallet is being restored on this device: 42 % read.';

test('#6019 a paid join waits for the wallet being restored; a free one does not; its open is started once', async () => {
  const a = PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118'), b = PAGE.indexOf('    // A STAKE AND AN ORDER ASKED FROM A HOSTED ROUND', a);
  const opens = [];
  const w = { console: { log() {}, warn() {} }, Date, Math, Number, String, BigInt, Array, Object, JSON, Map, Set, ArrayBuffer, Promise, Infinity };
  w.window = w; w.walletSeed = () => new Uint8Array(32);
  w.ARENA_BROWSER_STORE = () => ({ getItem: () => null, setItem() {} });
  w.ARENA_LOCK_WASM = async () => ({ default: async () => {}, LockClient: null });
  let restoring = { running: true, percent: 42 };
  w.ARENACLIENT = { inviteNamesFederation: () => true, rememberedInvite: () => 'inv', fromHex: (h) => h, walletRestoring: () => restoring, restoringWords: () => WORDS,
    openPlayerWallet: (o) => { opens.push(o.federationId); return new Promise(() => {}); } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  const row = (stake) => ({ id: R, entryCloseMs: Date.now() + 600000, contract: { federationId: Uint8Array.from(Buffer.from(B, 'hex')), stakeMsat: String(stake) } });
  const o = { bal: { sats: 3000, parts: [{ federation: B, sats: 3000 }] } }, fit = { id: R, move: false };
  for (let i = 0; i < 3; i++) { const r = w.ARENA_HOSTED_READY(fit, row(100000), o); assert.deepEqual([r.go, r.restoring, r.why], [false, true, WORDS]); }
  await wait(20);
  assert.deepEqual(opens, [B], 'opened once, not on every paint');
  assert.equal(w.ARENA_HOSTED_READY(fit, row(0), o).go, true);
  restoring = null;
  assert.equal(w.ARENA_HOSTED_READY(fit, row(100000), o).go, true, 'restored: joined');
});

test('#6019 the lobby\'s wait does not end after 3 minutes while the wallet is being restored', () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {'), lob = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  const head = '      const paint = () => {\n', p0 = lob.indexOf(head);
  const box = { clock: 1797534720000, joined: [], notes: new Map(), entersInGame: false, Number, String, Math, console: { log() {}, warn() {} }, ARENACLIENT: {}, openRows: () => [{ id: R, contract: {} }], pickOf: (x) => x[0] };
  box.Date = { now: () => box.clock }; let ready = { go: false, restoring: true, why: WORDS };
  box.window = { ARENA_PAID_PICK: (id) => ({ id, why: '' }), ARENA_HOSTED_READY: () => ready, ARENA_LOBBY_ACT: { join: (id) => { box.joined.push(id); return true; } } };
  vm.createContext(box);
  vm.runInContext('var tapped = null;\nvar quiet = false, tapStakes = false, market = false, freeOffered = false, autoDone = false, gaveUp = "", left = new Set(), tapOld = () => false, clockStops = () => false;\n' + lob.slice(lob.indexOf('      const retryMissed = '), lob.indexOf('      window.ARENA_HOSTED_PLAY = join;'))
    + '\nthis.join = join; this.tick = () => {\n' + lob.slice(p0 + head.length, lob.indexOf('        const open = openRows();', p0)) + '};', box);
  box.join(100);
  for (let i = 0; i < 600; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, [], 'joined after 3 min though the wallet is not there');
  assert.equal(box.notes.get(100), WORDS);
  ready = { go: true, why: '' }; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, [R], 'joined once it is');
});

test('#6019 the lobby\'s join refuses a stake or an order before anything of it starts, while the wallet is being restored', () => {
  const a = PAGE.indexOf('        join(id, { holdUntilMs = 0, next = false, link = false, leave = false'), b = PAGE.indexOf('          // ANOTHER TAB OF THIS BROWSER IS IN A PAID RUN', a);
  assert.ok(a > 0 && b > a);
  const run = ({ free = false, link = false, restoring = true, pick = null } = {}) => {
    const row = { id: R, join: '?', free, joinable: true, stakeSats: 100, entryCloseMs: Date.now() + 600000, raw: { entryCloseMs: Date.now() + 600000, contract: { federationId: B, gameId: G } } };
    const window = { ARENA_LOBBY: [row], ARENA_LOBBY_ROWS: [row], ARENA_WALLET_RESTORING: () => (restoring ? { words: WORDS } : null) };
    const act = new Function('window', 'ARENACLIENT', 'pickFor', 'ORDER_CUTOFF_MS', 'console', 'return { ' + PAGE.slice(a, b) + " return 'went on'; } };")(window, { toHex: String }, () => pick, 3000, { log() {}, warn() {} });
    return { said: act.join(R, { link }), window };
  };
  const no = run();
  assert.equal(no.said, false);
  assert.equal(no.window.ARENA_JOIN_ANSWER.why, WORDS + ' Nothing was placed.');
  assert.equal(no.window.ARENA_JOIN_ANSWER.code, 'wallet-restoring');
  assert.equal(no.window.ARENA_JOIN.state, 'refused');
  assert.equal(run({ free: true, pick: { limitPrice: 5 } }).said, false, 'an order of a market');
  assert.equal(run({ free: true }).said, 'went on');
  assert.equal(run({ link: true }).said, 'went on', 'a reload of its own round link may hold its lock already');
  assert.equal(run({ restoring: false }).said, 'went on');
});

test('#6019 an order answered "no" at the close is dropped, not placed when the wallet opens later; one that is locking is left', async () => {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND'), b = PAGE.indexOf('    function openMoney(', a);
  for (const locking of [false, true]) {
    let off = 0; const Real = Date; class Clock extends Real { static now() { return Real.now() + off; } }
    const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} }, location: { pathname: '/', search: '' }, history: { state: null, replaceState() {} },
      URLSearchParams, Date: Clock, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, ARENACLIENT: { confirmOrderMost: () => 51 }, openMoney: async () => ({ ok: true }) };
    w.window = w;
    const rows = [{ id: R, joinable: true, stakeSats: 100, entryCloseMs: Real.now() + 200000 }];
    w.showTheLobbyIfOneWasNamed = async () => { w.ARENA_LOBBY_ROWS = rows; w.ARENA_LOBBY_ACT = { join: (id, { press }) => { w.ARENA_JOIN = press.join = { state: 'joining', why: '', stage: 'opening your wallet', round: id, locking }; w.ARENA_JOIN_ANSWER = { ok: true }; return true; } }; return true; };
    vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
    const p = w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 1, price: 50, size: 2, expiry: 0, costSats: 100 }, { game: G, index: 0 });
    await wait(400);
    off += 199000;   // past the 180 s and past the close
    const said = await p;
    assert.equal(said.ok, false);
    assert.equal(!!w.ARENA_JOIN.cancelled, !locking, locking ? 'a join that locks is finished' : 'told "no", and the join goes on: it is placed after all');
  }
});
