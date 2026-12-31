// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6018 (owner 2026-12-20: "the browser must not take the whole bandwidth when it fails, even when it succeeds"). Measured on the test
// machine: an imported seed's player wallet is recovered from the federation - 183 MB from its 7 guardians in 160 s on a fast link. On a slower
// link the open was cut at 180 s ("the federation did not open the player wallet in 180 s - press PLAY again", 12 times in 25 min) while the
// recovery went on, and every lobby answer after the cut (a) started one more recovery beside the running ones and (b) emptied the half-recovered
// store first (#4904 took it for a wallet "joined empty"), so each one began from zero. ~245 connections, 1.6 MB/s, the link starved.
// Now: a running recovery is waited for, never doubled; a cut one is resumed from its store, never emptied; one recovery of a tab at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pointText } from '../src/restore-point.js';
import { openPlayerWallet, walletStoreFor, walletSecretFor, markSeedRecover } from '../src/page-lock.js';
import { FIRST_BESIDE_MS } from '../src/recovery-turn.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { noteInvite, forgetGuardianInvites } from '../src/guardian-invites.js';

const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const toHex = (b) => Buffer.from(b).toString('hex');
function tab() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}
// a lock client whose recovery runs until released, writing its progress into the store as Fedimint does (a row per slice scanned)
function slowRecovery() {
  const calls = [], running = [];
  const client = () => ({ balanceMsat: async () => 0n });
  const LC = {
    recover: (i, f, s, st) => { calls.push('recover'); st.put('2f', 'the config'); st.put('31', 'the state, both written before the first slice'); st.put('recovery-state', 'slice 1 of 9'); let done; const p = new Promise((r) => { done = () => r(client()); }); running.push(done); return p; },
    join: (i, f, s, st) => { calls.push(JSON.parse(st.entries()).length ? 'join-kept' : 'join-empty'); let done; const p = new Promise((r) => { done = () => r(client()); }); running.push(done); return p; },
  };
  return { LC, calls, running };
}

test('kanban #6018: a recovery cut at joinWaitMs is waited for again, never started a second time and never emptied', async () => {
  const fed = new Uint8Array(32).fill(0x61), seed = new Uint8Array(32).fill(0x62);
  const L = tab(); markSeedRecover(L, toHex(seed));
  const R = slowRecovery(), steps = [];
  const open = () => openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: R.LC, storage: L, joinWaitMs: 60, onStep: (s) => steps.push(s) });
  // the lobby's open and three retries after the cut, as every lobby answer made them
  for (let i = 0; i < 4; i++) await assert.rejects(open(), /did not open the player wallet in 0 s - press PLAY again/);
  console.log('  FACTS:', JSON.stringify({ calls: R.calls, steps: steps.slice(0, 4) }));
  assert.deepEqual(R.calls, ['recover'], `one recovery, not one per retry: ${R.calls.join(', ')}`);
  assert.ok(!steps.some((s) => /joined empty here before/.test(s)), 'the half-recovered store was emptied and recovered from zero');
  const store = walletStoreFor(L, fed, walletSecretFor(seed, fed));
  assert.equal(JSON.parse(store.entries()).length > 0, true, 'the recovery progress is still in the store');
  // the recovery finishes: the next press gets that very wallet, still without a second client
  R.running[0]();
  const w = await open();
  assert.ok(w && typeof w.balanceMsat === 'function');
  assert.deepEqual(R.calls, ['recover']);
});

test('kanban #6018: a recovery cut on an earlier page is resumed from its kept store (a join of the store), not emptied and recovered from zero', async () => {
  const fed = new Uint8Array(32).fill(0x63), seed = new Uint8Array(32).fill(0x64);
  const L = tab(); markSeedRecover(L, toHex(seed));
  const R = slowRecovery();
  await assert.rejects(openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: R.LC, storage: L, joinWaitMs: 40 }), /press PLAY again/);
  // a reload: no open in memory (another storage object over the same rows), the recovery's rows kept
  const L2 = { ...L, get length() { return L.m.size; } };
  const R2 = slowRecovery(), steps = [];
  const p = openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: R2.LC, storage: L2, joinWaitMs: 5000, onStep: (s) => steps.push(s) });
  R.running[0]();                                    // the earlier page's recovery ends (its tab closed): the turn passes on
  for (let i = 0; i < 50 && !R2.running.length; i++) await new Promise((r) => setTimeout(r, 5));
  R2.running[0]();
  await p;
  console.log('  FACTS:', JSON.stringify({ calls: R2.calls, steps }));
  assert.deepEqual(R2.calls, ['join-kept'], 'the kept recovery store was emptied and recovered again');
  assert.ok(!steps.some((s) => /joined empty here before/.test(s)));
});

test('kanban #6018: two federations\' recoveries in one tab run one after the other, not side by side', async () => {
  const seed = new Uint8Array(32).fill(0x66);
  const fa = new Uint8Array(32).fill(0x71), fb = new Uint8Array(32).fill(0x72);
  const L = tab(); markSeedRecover(L, toHex(seed));
  const R = slowRecovery();
  const a = openPlayerWallet({ federationId: fa, invite: INVITE, seed, LockClient: R.LC, storage: L, joinWaitMs: 5000 });
  const b = openPlayerWallet({ federationId: fb, invite: INVITE, seed, LockClient: R.LC, storage: L, joinWaitMs: 5000 });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(R.calls.length, 1, `two recoveries ran at once: ${R.calls.join(', ')}`);
  R.running[0]();
  await a;
  for (let i = 0; i < 50 && R.running.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(R.calls, ['recover', 'recover']);
  R.running[1]();
  await b;
});

test('kanban #6018: the lobby opens the player wallet again after a failure only after a backoff, not on every lobby answer', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = html.indexOf('      function warmPlayerWallet(named, rows) {');
  const to = html.indexOf('\n      }\n', from) + 8;
  assert.ok(from > 0 && to > from, 'warmPlayerWallet not found in the page');
  let opens = 0;
  const window = { ARENA_LOCK_WASM: async () => { opens += 1; throw new Error('the federation did not open the player wallet in 180 s - press PLAY again'); } };
  const ARENACLIENT = { roundLocks: () => true, toHex: (b) => String(b), inviteNamesFederation: () => true };
  const warm = new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'donationBps', 'combineWallets', 'console',
    html.slice(from, to) + '\nreturn warmPlayerWallet;')(window, ARENACLIENT, () => new Uint8Array(32), () => null, () => 0, async () => {}, { log: () => {} });
  const rows = [{ free: false, raw: { contract: { federationId: 'f' } } }];
  const named = { federation: 'fed11x' };
  for (let i = 0; i < 5; i++) { warm(named, rows); await (window.ARENA_WALLET_WARM || Promise.resolve()); await new Promise((r) => setImmediate(r)); }
  console.log('  FACTS:', JSON.stringify({ opens, after: window.ARENA_WALLET_WARM_AFTER - Date.now() }));
  assert.equal(opens, 1, `five lobby answers opened the wallet ${opens} times after it failed`);
  assert.ok(window.ARENA_WALLET_WARM_AFTER - Date.now() > 10000, 'no backoff set after the failure');
  window.ARENA_WALLET_WARM_AFTER = 0;
  warm(named, rows); await window.ARENA_WALLET_WARM; await new Promise((r) => setImmediate(r));
  assert.equal(opens, 2);
  assert.ok(window.ARENA_WALLET_WARM_AFTER - Date.now() > 25000, 'the backoff does not grow');
});

// ---- kanban #7016: A FEDERATION THAT DOES NOT ANSWER HOLDS NO OTHER WALLET'S RESTORE. An imported seed is looked for in every listed federation; read in the
// code: the silent one held the only turn for ten minutes, and today's wallet, still waiting for its turn, was refused as "did not open" after three.
// The clock is the test's own: minutes pass in milliseconds, a second at a time, and every timer fires when it is due.
const LIMIT = 180, id = (n) => new Uint8Array(32).fill(n);
const X = id(0x81), Y = id(0x82), Z = id(0x83), SEED = id(0x84);
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
let copies = 0;
/** Another tab, or the same one after a reload: the module with nothing in its memory. */
const page = () => import(`../src/page-lock.js?turn-7016-${copies += 1}`);
const two = (n) => n.toString(16).padStart(2, '0');
// The lock client as it is seen from outside: a recovery writes the config and the state, then a checkpoint row after every slice; opened again on a kept
// store it goes on from that row; it answers once the last slice is in; it is never cut. `everyS` null: this federation does not answer (its wallet writes
// other rows, which are no progress).
function federations(plan) {
  const events = [], live = new Map(), most = { n: 0 };
  const read = (how) => (invite, fedHex, secret, st) => {
    const name = fedHex.slice(0, 2), p = plan[name], total = p.slices, rows = new Map(JSON.parse(st.entries()));
    let at = rows.has('ff0021') ? parseInt(rows.get('ff0021').slice(0, 2), 16) : 0;
    events.push({ name, how, from: at, s: Math.round(Date.now() / 1000) });
    if (at >= total) { return Promise.resolve({ balanceMsat: async () => 5000n }); }   // read back already: nothing to read
    live.set(name, (live.get(name) || 0) + 1); most.n = Math.max(most.n, [...live.values()].reduce((a, b) => a + b, 0)); most[name] = Math.max(most[name] || 0, live.get(name));
    st.put('2f', '01'); st.put('31', '0003010100'); st.put('ff0021', two(at) + two(total));
    return new Promise((ok, no) => {
      p.fail = () => { live.set(name, live.get(name) - 1); no(new Error('the guardians refused it')); };
      const slice = () => { at += 1; st.put('ff0021', two(at) + two(total)); if (at < total) { setTimeout(slice, p.everyS * 1000); return; } live.set(name, live.get(name) - 1); events.push({ name, how: 'done', s: Math.round(Date.now() / 1000) }); ok({ balanceMsat: async () => 5000n }); };
      p.wake = (everyS) => { p.everyS = everyS; setTimeout(slice, everyS * 1000); };
      if (p.everyS) setTimeout(slice, p.everyS * 1000); else st.put('aa01', 'a guardian\'s address');
    });
  };
  return { LC: { recover: read('recover'), join: read('join') }, plan, events, most, began: (f) => events.filter((e) => e.name === toHex(f).slice(0, 2) && e.how !== 'done') };
}
// THE GUARDIANS AS A QUESTION SEES THEM: each federation's invite names four; says(fed, i): 'answers' (a result), 'error' (an error answer), 'mute' (opens, says nothing),
// 'dead' (never opens) or 'refused' (fails at once). `afterS`: how long an answer is on its way, a number or (fed) => number
const inviteOf = (fed, n = 4) => inviteForGuardians(fed, Array.from({ length: n }, (_, i) => ({ url: `wss://g${i}.f${toHex(fed).slice(0, 2)}.example/`, peer: i })));
function guardianSockets(says, afterS = 0) {
  const made = [];
  class Socket {
    constructor(url) {
      const [, i, fed] = /g(\d+)\.f([0-9a-f]{2})\./.exec(url);
      Object.assign(this, { fed, how: says(fed, Number(i)), closed: false, sent: [] }); made.push(this);
      if (this.how !== 'dead') queueMicrotask(() => { if (this.how === 'refused') this.onerror?.({}); else this.onopen?.({}); });
    }
    send(text) {
      const q = JSON.parse(text); this.sent.push(q);
      if (this.how === 'mute') return;
      const body = this.how === 'error' ? { error: { code: -32601, message: 'no such method' } } : { result: 7 };
      const say = () => { if (!this.closed) this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: q.id, ...body }) }); };
      const wait = typeof afterS === 'function' ? afterS(this.fed) : afterS;
      if (wait) setTimeout(say, wait * 1000); else queueMicrotask(say);
    }
    close() { this.closed = true; }
  }
  return { Socket, made };
}
function useSockets(t, sockets) {
  const was = globalThis.WebSocket; globalThis.WebSocket = sockets.Socket; t.after(() => { globalThis.WebSocket = was; });
  return sockets;
}
async function world(t, plan) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000_000 });
  const L = tab(); markSeedRecover(L, toHex(SEED));
  const F = federations(plan), t0 = Date.now(), now = () => Math.round((Date.now() - t0) / 1000);
  // a federation that brings no slice does not answer its guardians' question either, unless the case says so
  const asked = useSockets(t, guardianSockets((f, i) => plan[f]?.guardians?.[i] ?? (plan[f]?.everyS === null ? 'dead' : 'answers')));
  const open = (M, fed, storage = L, invite = inviteOf(fed)) => {
    const o = { state: 'waiting', at: null, steps: [] };
    M.openPlayerWallet({ federationId: fed, invite, seed: SEED, LockClient: F.LC, storage, onStep: (s) => o.steps.push(s) }).then((w) => { o.state = 'open'; o.at = now(); o.wallet = w; }, (e) => { o.state = 'refused'; o.at = now(); o.error = e; });
    return o;
  };
  const pass = async (s) => { await settle(); for (let i = 0; i < s; i++) { t.mock.timers.tick(1000); await settle(); } };
  const start = (f) => F.began(f).map((e) => e.s - t0 / 1000);
  return { L, F, M: await page(), open, pass, now, start, asked };
}

test('kanban #7016: a silent federation opened first does not keep today\'s wallet shut', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 6, everyS: 10 } });
  const x = W.open(W.M, X), y = W.open(W.M, Y);
  await W.pass(700);
  console.log('  FACTS:', JSON.stringify({ x: [x.state, x.at], y: [y.state, y.at, y.error && y.error.message], yBegan: W.start(Y) }));
  assert.equal(y.state, 'open', `today's wallet: ${y.state} after ${y.at} s, its read began at ${W.start(Y)} s`);
  assert.ok(y.at <= LIMIT + 65, `it opened only after ${y.at} s`);
  assert.equal(x.state, 'refused'); assert.equal(x.error.recoveryRunning, true);
  assert.equal(W.F.most['81'], 1); assert.equal(W.F.most['82'], 1);
});

test('kanban #7016: a restore that moves, however slowly, keeps its turn, and the one that waits is not refused for waiting', async (t) => {
  const W = await world(t, { 81: { slices: 6, everyS: 170 }, 82: { slices: 3, everyS: 10 } });
  const x = W.open(W.M, X), y = W.open(W.M, Y);
  await W.pass(1100);
  assert.equal(x.state, 'open'); assert.equal(y.state, 'open');
  assert.ok(W.start(Y)[0] >= 1020, `the second began at ${W.start(Y)} s, before the first was through at 1020 s`);
  assert.equal(W.F.most.n, 1, 'two restores ran side by side');
});

test('kanban #7016: only its own progress keeps a turn: an older restore reading on beside it is none of the silent one\'s', async (t) => {
  // X is silent, loses its turn to Z (silent too), and wakes: while X reads, Y waits - and once X is through, Z's silence holds Y no longer
  const W = await world(t, { 81: { slices: 4, everyS: null }, 83: { slices: 4, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); W.open(W.M, Z); const y = W.open(W.M, Y);
  await W.pass(LIMIT + 60); assert.deepEqual(W.start(Z), [LIMIT]);
  W.F.plan['81'].wake(60);                 // 300, 360, 420, 480 s: through at 480, Z silent since 180
  await W.pass(300);
  assert.equal(y.state, 'open', `today's wallet: ${y.state}, began ${W.start(Y)}`);
  assert.ok(W.start(Y)[0] >= 480 && W.start(Y)[0] <= 482, `it began at ${W.start(Y)} s`);
  assert.equal(W.F.most.n, 2);             // X woke beside Z; Y was not put on top of the one that reads
});

test('kanban #7016: the silent one answers again just before its turn is over: it keeps it', async (t) => {
  const W = await world(t, { 81: { slices: 4, everyS: null }, 82: { slices: 3, everyS: 10 } });
  const x = W.open(W.M, X), y = W.open(W.M, Y);
  await W.pass(LIMIT - 21); W.F.plan['81'].wake(20);
  await W.pass(200);
  assert.equal(x.state, 'open'); assert.equal(y.state, 'open'); assert.equal(W.F.most.n, 1);
  assert.deepEqual([W.F.began(X).length, W.F.began(Y).length], [1, 1]);
});

test('kanban #7016: the silent one answers again after its turn: both end, each read once, and it is there at the next press', async (t) => {
  const W = await world(t, { 81: { slices: 4, everyS: null }, 82: { slices: 6, everyS: 10 } });
  const x = W.open(W.M, X), y = W.open(W.M, Y);
  await W.pass(LIMIT + 1); W.F.plan['81'].wake(5);
  await W.pass(80);
  assert.equal(x.state, 'refused'); assert.equal(y.state, 'open');
  const again = W.open(W.M, X); await W.pass(1);
  assert.equal(again.state, 'open');
  assert.deepEqual(W.F.events.filter((e) => e.how !== 'done').map((e) => e.how), ['recover', 'recover']);
});

test('kanban #7016: three federations, two of them silent: the third is read after both', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 83: { slices: 9, everyS: null }, 82: { slices: 6, everyS: 10 } });
  W.open(W.M, X); W.open(W.M, Z); const y = W.open(W.M, Y);
  await W.pass(700);
  assert.equal(y.state, 'open', `today's wallet: ${y.state} after ${y.at} s`);
  assert.deepEqual([W.start(Z), W.start(Y)], [[LIMIT], [2 * LIMIT]]);
});

test('kanban #7016: every federation silent: each open ends by name, is never run twice, and the words do not say it is being read', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 9, everyS: null } });
  const x = W.open(W.M, X), y = W.open(W.M, Y);
  await W.pass(60);
  assert.match(W.M.restoringWords(W.M.walletRestoring(W.L, SEED, X)), /is being restored on this device/);
  await W.pass(2 * LIMIT);
  for (const o of [x, y]) { assert.equal(o.state, 'refused'); assert.match(o.error.message, /did not open the player wallet in 180 s/); assert.equal(o.error.recoveryRunning, true); }
  const r = W.M.walletRestoring(W.L, SEED, Y), words = W.M.restoringWords(r);
  assert.ok(r && r.still === true, 'the wallet still has to be restored, and stands still');   // so no stake goes out of it
  assert.equal(W.M.recoveryNow().still, true);
  assert.doesNotMatch(words, /is being restored/); assert.match(words, /does not answer/); assert.match(words, /sats are safe/);
  const again = W.open(W.M, Y); await W.pass(LIMIT + 1);
  assert.equal(again.state, 'refused'); assert.deepEqual([W.F.began(X).length, W.F.began(Y).length], [1, 1]);
});

test('kanban #7016: the federation the player is in is read before the older ones that wait', async (t) => {
  const W = await world(t, { 81: { slices: 5, everyS: 10 }, 83: { slices: 5, everyS: 10 }, 82: { slices: 5, everyS: 10 } });
  W.open(W.M, X); W.open(W.M, Z); await W.pass(5);
  const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(200);
  assert.deepEqual([W.start(X), W.start(Y), W.start(Z)], [[0], [50], [100]]); assert.equal(y.state, 'open'); assert.equal(W.F.most.n, 1);
});

// The silent read is under way before the player's federation is asked for: it kept the turn for its 180 s, and today's wallet (a read of 60 s) was open after 240 s
for (const [name, askS, named] of [['asked 5 s after it', 5, false], ['asked 30 s after it', 30, false], ['named first, asked after 20 s, past the time its place is kept', 20, true]]) {
  test(`kanban #7016: a silent restore already under way does not hold the federation the player is in: ${name}`, async (t) => {
    const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 6, everyS: 10 }, 83: { slices: 3, everyS: 10 } });
    if (named) W.M.restoreFirst(W.L, Y);
    W.open(W.M, X); const z = W.open(W.M, Z); await W.pass(askS);
    const y = W.open(W.M, Y); if (!named) W.M.restoreFirst(W.L, Y);
    await W.pass(420);
    console.log('  FACTS:', JSON.stringify({ x: W.start(X), y: [y.state, y.at, W.start(Y)], z: [z.state, z.at, W.start(Z)], most: W.F.most }));
    assert.equal(W.start(X).length, 1); assert.ok(W.start(X)[0] < askS, 'the silent read was not under way');
    assert.equal(y.state, 'open'); assert.ok(y.at <= Math.max(askS, W.start(X)[0] + FIRST_BESIDE_MS / 1000) + 61, `today's wallet opened at ${y.at} s, asked for at ${askS} s`);
    assert.equal(z.state, 'open'); assert.ok(W.start(Z)[0] >= LIMIT, `an older one that waits began at ${W.start(Z)} s, beside the silent one`);
    assert.deepEqual([W.F.most['81'], W.F.most['82'], W.F.most['83'], W.F.most.n], [1, 1, 1, 2]);
  });
}

test('kanban #7016: the first one does not start beside another wallet of its own federation, nor a second time', async (t) => {
  const W = await world(t, { 82: { slices: 9, everyS: null } }), other = id(0x85); markSeedRecover(W.L, toHex(other));
  W.M.restoreFirst(W.L, Y);
  W.M.openPlayerWallet({ federationId: Y, invite: INVITE, seed: other, LockClient: W.F.LC, storage: W.L }).catch(() => {});
  await W.pass(30); W.open(W.M, Y); await W.pass(LIMIT - 40);
  assert.deepEqual(W.start(Y), [0]); await W.pass(20); assert.equal(W.start(Y).length, 2);
});

test('kanban #7016: after a reload in the middle it is first again, though an older one is opened earlier, and goes on where it stood', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 8, everyS: 10 } });
  W.M.restoreFirst(W.L, Y); W.open(W.M, Y); W.open(W.M, X); await W.pass(35);
  const L2 = { ...W.L, get length() { return W.L.m.size; } }, M2 = await page(), from = W.now();
  W.F.plan['82'].everyS = 10; const before = W.F.events.length;
  W.open(M2, X, L2); await W.pass(3); const y = W.open(M2, Y, L2); await W.pass(60);
  const after = W.F.events.slice(before).filter((e) => e.how !== 'done');
  assert.deepEqual(after.slice(0, 1).map((e) => [e.name, e.how, e.from]), [['82', 'join', 3]], JSON.stringify(after));
  assert.equal(y.state, 'open'); assert.ok(y.at - from <= 60, `opened ${y.at - from} s after the reload`);
});

test('kanban #7016: the older ones do not wait for a first one that is never opened, nor for one that needs no restore', async (t) => {
  const W = await world(t, { 81: { slices: 3, everyS: 10 }, 82: { slices: 3, everyS: 10 } });
  W.M.restoreFirst(W.L, Y); const x = W.open(W.M, X); await W.pass(50);
  assert.equal(x.state, 'open', `the older one: began ${W.start(X)}`); assert.ok(W.start(X)[0] <= 10);
  W.open(W.M, Y); await W.pass(40);
  const M2 = await page(), L2 = { ...W.L, get length() { return W.L.m.size; } }, at = W.now();
  W.L.m.delete('arena.wallet.recovered.8181818181818181.' + [...W.L.m.keys()].find((k) => k.startsWith('arena.wallet.recovered.8181')).split('.').pop());
  W.open(M2, X, L2); await W.pass(1);
  assert.ok(W.start(X)[1] - at <= 1, `it waited for a wallet that is there: ${W.start(X)}`);
});

test('kanban #7016: two tabs: a silent restore in one holds nothing in the other', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(5);
  const M2 = await page(), L2 = { ...W.L, get length() { return W.L.m.size; } }, y = W.open(M2, Y, L2);
  await W.pass(31);
  assert.equal(y.state, 'open'); assert.equal(W.F.most['82'], 1);
});

test('kanban #7016: a page that slept gives the running restore its time again before the next one starts', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); W.open(W.M, Y); await W.pass(20);
  t.mock.timers.tick(3_600_000); await settle();
  assert.deepEqual(W.start(Y), [], 'the turn passed the moment the page woke');
  await W.pass(LIMIT + 2);
  assert.equal(W.start(Y).length, 1);
});

// ---- A SLOW LINE IS NOT A SILENT FEDERATION: two reads of one tab share the line, and a healthy one may bring its next slice late
const F1 = FIRST_BESIDE_MS / 1000;

test('kanban #7016: three changes of the player\'s federation start at most two reads', async (t) => {
  // every read is silent; the guardians of the player's own federations answer: they are the measure that the line does
  const silent = { slices: 9, everyS: null }, own = { ...silent, guardians: ['answers', 'answers', 'answers', 'answers'] }, W = await world(t, { 81: { ...silent }, 82: { ...own }, 83: { ...own }, 85: { ...own } }), V = id(0x85);
  W.open(W.M, X); await W.pass(5);
  const name = (fed) => { W.open(W.M, fed); W.M.restoreFirst(W.L, fed); };
  name(Y); await W.pass(F1 + 5); name(Z); await W.pass(F1 + 5); name(V); await W.pass(5);
  W.M.restoreFirst(W.L, Z); await W.pass(1); W.M.restoreFirst(W.L, V); await W.pass(1);
  assert.ok(W.now() < LIMIT, `the case is over at ${W.now()} s, the silent ones have lost no turn yet`);
  assert.equal(W.start(Y).length, 1, 'the player\'s federation was not read beside the silent one');
  assert.deepEqual([W.F.most.n, W.start(Z), W.start(V)], [2, [], []]);
});

test('kanban #7016: a read that moves every 20 s is not taken for silent', async (t) => {
  const W = await world(t, { 81: { slices: 6, everyS: 20 }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(200);
  assert.deepEqual([W.start(X), W.start(Y), y.state, W.F.most.n], [[0], [120], 'open', 1]);
});

test('kanban #7016: a read that has moved holds the player\'s federation for twice its longest gap', async (t) => {
  const gap = Math.round(F1 * 0.75), later = Math.round(F1 * 1.25), W = await world(t, { 81: { slices: 4, everyS: gap }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  W.F.plan['81'].everyS = later;      // the first slice after `gap`, every later one in `later`
  await W.pass(gap + 3 * later + 40);
  assert.deepEqual([W.start(Y), y.state, W.F.most.n], [[gap + 3 * later], 'open', 1]);
});

test('kanban #7016: a read without any slice holds the player\'s federation for FIRST_BESIDE_MS', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(F1 + 40);
  assert.ok(F1 >= 35, `${F1} s: a slow line brings its first slices later than that`);
  assert.deepEqual([W.start(Y), y.state], [[F1], 'open']);
});

test('kanban #7016: the percent does not change its federation while the player\'s own is read', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 9, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(F1 + 3);
  assert.equal(W.start(Y).length, 1); W.F.plan['81'].wake(10);      // both move now, X three seconds after each slice of Y
  const named = [];
  for (let i = 0; i < 70; i++) { await W.pass(1); if (y.state !== 'open') named.push(W.M.recoveryNow().federation); }
  assert.ok(named.length > 40, `${named.length} s watched`);
  assert.deepEqual([...new Set(named)], [toHex(Y)]);
  while (y.state !== 'open') await W.pass(1);
  assert.equal(W.M.recoveryNow().federation, toHex(X), 'the player\'s is there: the one that reads on is named');
});

// ---- A READ THAT WAS GIVEN UP: the page's merge waits some seconds for a kept phrase's wallet, then lets its phrase go (forgetPhraseWallets) while the read runs on, and asks again minutes later
const giveUp = async (W, fed) => { const o = W.open(W.M, fed); await W.pass(10); W.M.forgetPhraseWallets(toHex(SEED)); await W.pass(1); return o; };

test('kanban #7016: a read that was given up is never joined by a second one, however long it is silent; another wallet has its turn meanwhile', async (t) => {
  const W = await world(t, { 81: { slices: 3, everyS: null }, 82: { slices: 3, everyS: 10 } });
  await giveUp(W, X); const y = W.open(W.M, Y), asked = [];
  for (let i = 0; i < 6; i++) { await W.pass(109); asked.push(await giveUp(W, X)); }     // 6 more merges, 720 s
  assert.equal(y.state, 'open'); assert.deepEqual(W.start(Y), [LIMIT]);
  assert.deepEqual([W.F.most['81'], W.F.began(X).length], [1, 1], 'two readers over one store');
  for (const o of asked) { assert.equal(o.state, 'refused', 'an ask whose phrase was let go waits on'); assert.equal(o.error.recoveryRunning, true); }
  const a = W.open(W.M, X), b = W.open(W.M, X); W.F.plan['81'].wake(5); await W.pass(17);
  assert.deepEqual([a.state, b.state], ['open', 'open'], `${a.error} ${b.error}`);
  assert.deepEqual(W.F.events.filter((e) => e.name === '81' && e.how !== 'done').map((e) => [e.how, e.from]), [['recover', 0], ['join', 3]], 'it is joined once, from the store that was read back');
  assert.equal(W.F.most['81'], 1); assert.equal(W.M.walletRestoring(W.L, SEED, X), null);
});

test('kanban #7016: the read that was given up fails: one of those that wait goes on from where it stood, the others wait for that one', async (t) => {
  const W = await world(t, { 81: { slices: 5, everyS: 10 } });
  await giveUp(W, X); const a = W.open(W.M, X), b = W.open(W.M, X); await W.pass(12);
  W.F.plan['81'].fail(); W.F.plan['81'].everyS = 10; await W.pass(60);
  assert.deepEqual([a.state, b.state], ['open', 'open'], `${a.error} ${b.error}`);
  assert.equal(W.F.most['81'], 1); assert.deepEqual(W.F.began(X).map((e) => [e.how, e.from]), [['recover', 0], ['join', 2]]);
});

test('kanban #7016: given up before its turn: it is queued once, and its place holds nobody up', async (t) => {
  const W = await world(t, { 81: { slices: 3, everyS: 100 }, 82: { slices: 2, everyS: 10 }, 83: { slices: 2, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); await giveUp(W, Y); await giveUp(W, Y);
  const y = W.open(W.M, Y), z = W.open(W.M, Z); await W.pass(400);
  assert.deepEqual([y.state, z.state], ['open', 'open']); assert.equal(W.F.most.n, 1);
  assert.deepEqual(W.F.began(Y).map((e) => e.how), ['recover', 'join']); assert.deepEqual(W.start(Z), [320]);
});

test('kanban #7016: the wallet is read afresh by a client that is held: an open after its phrase was let go waits for that read', async (t) => {
  const W = await world(t, { 82: { slices: 3, everyS: 10 } });
  const y = W.open(W.M, Y); await W.pass(31); W.M.forgetPhraseWallets(toHex(SEED));
  let read = null; y.wallet.recoverAfresh().then(() => { read = 'done'; }, (e) => { read = e.message; }); await W.pass(5);
  assert.equal(W.F.began(Y).length, 2);
  const again = W.open(W.M, Y); await W.pass(60);
  assert.equal(again.state, 'open'); assert.equal(read, 'done'); assert.equal(W.F.most['82'], 1);
});

test('kanban #7016: a read begun by a held client is longer than the limit: an open that waits for it is not refused while it moves', async (t) => {
  const W = await world(t, { 82: { slices: 6, everyS: 10 } });
  const y = W.open(W.M, Y); await W.pass(61); W.M.forgetPhraseWallets(toHex(SEED));
  W.F.plan['82'].everyS = 60;   // the second read takes 360 s, twice the limit
  let read = null; y.wallet.recoverAfresh().then(() => { read = 'done'; }, (e) => { read = e.message; }); await W.pass(5);
  const again = W.open(W.M, Y); await W.pass(LIMIT + 60);
  assert.deepEqual([again.state, read], ['waiting', null], again.error);
  await W.pass(130);
  assert.deepEqual([again.state, read, W.F.most['82']], ['open', 'done', 1], again.error);
});

test('kanban #7016: a read begun by a held client that stands still: the open that waits is refused after the limit, and nothing is opened beside it', async (t) => {
  const W = await world(t, { 82: { slices: 3, everyS: 10 } });
  const y = W.open(W.M, Y); await W.pass(31); W.M.forgetPhraseWallets(toHex(SEED));
  W.F.plan['82'].everyS = null;
  y.wallet.recoverAfresh().catch(() => {}); await W.pass(5);
  const began = W.F.began(Y).length, again = W.open(W.M, Y); await W.pass(LIMIT - 10);
  assert.equal(again.state, 'waiting');
  await W.pass(20);
  assert.deepEqual([again.state, W.F.began(Y).length, W.F.most['82']], ['refused', began, 1]);
});

for (const [name, before, asleep] of [['60 s', 100, 60], ['60 s, ending just after the limit', 130, 60], ['90 s, ending just after the limit', 95, 90], ['10 minutes', 100, 600], ['a minute, just before its limit', 178, 60]])
  test(`kanban #7016: a page that slept ${name}: the healthy read keeps its turn, and nobody says its federation does not answer`, async (t) => {
    const W = await world(t, { 81: { slices: 3, everyS: null }, 82: { slices: 3, everyS: 10 } });
    const x = W.open(W.M, X); W.open(W.M, Y); await W.pass(before);
    const says = () => { const words = W.M.restoringWords(W.M.walletRestoring(W.L, SEED, X)); assert.doesNotMatch(words, /does not answer/, `at ${W.now()} s`); assert.equal(W.M.recoveryNow().still, false); };
    t.mock.timers.tick(asleep * 1000); says(); await settle(); says();
    await W.pass(LIMIT - 5); says();
    assert.deepEqual([W.start(Y), x.state], [[], 'waiting'], 'the sleep was counted as silence');
    await W.pass(10);
    assert.match(W.M.restoringWords(W.M.walletRestoring(W.L, SEED, X)), /does not answer/);
    assert.deepEqual([W.start(Y).length, x.state], [1, 'refused']);
  });

test('kanban #7016: a hidden tab, its timers a minute late one after the other, is awake: a silent federation loses its turn there too', async (t) => {
  const W = await world(t, { 81: { slices: 3, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); W.open(W.M, Y); await W.pass(20);
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(60_000); await settle(); }
  assert.equal(W.start(Y).length, 1); assert.ok(W.start(Y)[0] <= 20 + 60 + LIMIT + 60, `it began at ${W.start(Y)} s`);
});

test('kanban #7016: one wallet that moves is opened as before', async (t) => {
  const W = await world(t, { 82: { slices: 10, everyS: 30 } });
  const y = W.open(W.M, Y); await W.pass(301);
  assert.deepEqual([y.state, y.at, W.F.events.map((e) => e.how)], ['open', 300, ['recover', 'done']]);
  assert.equal(y.steps.filter((s) => /% read/.test(s)).length, 11);
  assert.equal(W.M.walletRestoring(W.L, SEED, Y), null); assert.equal(W.M.recoveryNow(), null);
});

test('kanban #7016: the page names the lobby\'s federation, and the one of the round he enters, before any older wallet is opened', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a > 0 && b > a, `the page has ${from.trim().slice(0, 50)}`); return html.slice(a, b); };
  const own = '82'.repeat(32), old = '81'.repeat(32), quiet = { log() {}, warn() {} }, said = [];
  const window = { ARENA_LEDGER_LOBBY: { federation: 'fed1own' }, ARENA_FED_LOADS: new Map([[old, { federation: old, invite: 'fed1old' }], [own, { federation: own, invite: 'fed1own' }]]),
    ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: { federationIdOf: (i) => (i === 'fed1own' ? own : old) } }) };
  const ARENACLIENT = { fromHex: (h) => h, toHex: (h) => String(h), seedRecovers: () => true, ledgerFederations: () => [], restoreFirst: (s, f) => said.push(`first ${f.slice(0, 2)}`),
    openPlayerWallet: (o) => { said.push(`open ${o.federationId.slice(0, 2)}`); return new Promise(() => {}); }, walletRestoring: () => ({ running: false, percent: null }), restoringWords: () => 'w', rememberedInvite: () => 'fed1own' };
  // the sum of the balances, asked before the lobby's own open (no BroadcastChannel: the page keeps its one open for good, and it would keep this process alive)
  new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'setTimeout', 'console', 'BroadcastChannel', cut('      window.ARENA_WALLETS = window.ARENA_WALLETS || new Map();', '      // WHERE THE MONEY SITS, ON A TAP'))(window, ARENACLIENT, () => id(1), () => ({ getItem: () => null }), () => 0, quiet, undefined);
  window.ARENA_SUM_BALANCES().catch(() => {}); await settle();
  assert.equal(said[0], 'first 82', said.join(', ')); assert.ok(said.includes('open 81') && said.includes('open 82'), said.join(', '));
  // the lobby's own open
  said.length = 0; const sums = []; window.ARENA_SUM_BALANCES = async () => { sums.push(said.length); };
  new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'checkFederationsEarly', 'testnet', 'named', 'setTimeout', 'console', cut('      window.ARENA_OPEN_WALLET_EARLY = function', '      window.ARENA_LEDGER_GATEWAYS = '))(window, ARENACLIENT, () => id(1), () => ({}), async () => {}, null, {}, () => 0, quiet);
  window.ARENA_OPEN_WALLET_EARLY({ federation: 'fed1own' }); await settle();
  assert.deepEqual([said, sums], [['first 82', 'open 82'], [1]]);
  // the round he enters, and none whose wallet is open or needs no restore
  said.length = 0; window.ARENA_BROWSER_STORE = () => ({}); window.ARENA_WALLETS = new Map([[own, {}]]);
  new Function('window', 'ARENACLIENT', 'walletSeed', 'console', cut('    window.ARENA_WALLET_RESTORING = (fedHex) => {', '    // THE GAME IS OPEN AND THE WALLET MAY NOT BE'))(window, ARENACLIENT, () => id(1), quiet);
  window.ARENA_WALLET_RESTORING(own); window.ARENA_WALLET_RESTORING(''); assert.deepEqual(said, []);
  window.ARENA_WALLET_RESTORING(old); await settle();
  assert.deepEqual(said, ['first 81', 'open 81']);
});

// ---- kanban #7016: A SLOW LINE IS NOT A SILENT FEDERATION. The lock client drops a slice after 30 s and more and asks again, so below about 49 KB/s the first slices
// come after 135 to 165 s. Before its first slice a read is silent for the player's federation only when its guardians, asked once, do not answer.

test('kanban #7016: guardians that answer while no slice ever comes keep the turn for its whole limit', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null, guardians: ['answers', 'answers', 'answers', 'answers'] }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(LIMIT + 40);
  assert.deepEqual([W.start(Y), y.state, W.F.most.n], [[LIMIT], 'open', 2]);
});

for (const [name, guardians, at] of [['two of four dead: silent', ['dead', 'dead', 'answers', 'answers'], F1], ['two of four refused: silent', ['refused', 'refused', 'answers', 'answers'], F1],
  ['one of four dead: it answers', ['dead', 'answers', 'answers', 'answers'], LIMIT], ['errors are answers too', ['error', 'error', 'error', 'mute'], LIMIT], ['open and mute: silent', ['mute', 'mute', 'mute', 'mute'], F1]]) {
  test(`kanban #7016: a read without any slice, its guardians ${name}`, async (t) => {
    const W = await world(t, { 81: { slices: 9, everyS: null, guardians }, 82: { slices: 3, everyS: 10 } });
    W.open(W.M, X); await W.pass(1); const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
    await W.pass(LIMIT + 40);
    assert.deepEqual([W.start(Y), y.state], [[at], 'open']);
  });
}

test('kanban #7016: the guardians are asked, the player\'s own beside them, only while another read waits, not again after a verdict, and every socket is closed', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null, guardians: ['answers', 'answers', 'answers', 'answers'] }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(100);
  assert.equal(W.asked.made.length, 0, 'asked although nobody waits');
  const y = W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(LIMIT + 40);
  assert.deepEqual([W.asked.made.map((s) => s.fed), W.asked.made.every((s) => s.closed), y.state], [['81', '81', '81', '81', '82', '82', '82', '82'], true, 'open']);
});

test('kanban #7016: the question is asked 20 s before the player\'s federation would be read beside', async (t) => {
  const W = await world(t, { 81: { slices: 9, everyS: null }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  await W.pass(F1 - 22); assert.equal(W.asked.made.length, 0);
  await W.pass(3); assert.equal(W.asked.made.length, 8);
});

test('kanban #7016: federationAnswers: what counts as an answer, and every socket closed', async (t) => {
  const { federationAnswers } = await import('../src/federation-answers.js');
  const ask = async (guardians, invite = inviteOf(X, guardians.length)) => {
    const G = guardianSockets((f, i) => guardians[i]);
    const a = await federationAnswers(invite, { WebSocketCtor: G.Socket, waitMs: 40 });
    assert.ok(G.made.every((s) => s.closed), 'a socket left open');
    return a;
  };
  assert.equal(await ask(['error', 'error', 'error', 'dead']), true);
  assert.equal(await ask(['mute', 'mute', 'mute', 'mute']), false);
  assert.equal(await ask(['answers', 'answers', 'dead', 'dead']), false);
  assert.equal(await ask(['answers', 'answers', 'answers', 'answers', 'answers', 'dead', 'dead']), true);
  assert.equal(await ask(['answers', 'answers', 'answers', 'answers', 'dead', 'dead', 'dead']), false);
  // no question can be put: it counts as answered
  // as the measure (the player's own federation) a doubt is no answer
  for (const [invite, more] of [[inviteOf(X), {}], ['fed11nonsense', { WebSocketCtor: guardianSockets(() => 'answers').Socket }], [undefined, { WebSocketCtor: guardianSockets(() => 'answers').Socket }],
    [inviteOf(X), { WebSocketCtor: class { constructor() { throw new Error('refused by the page\'s policy'); } } }]]) assert.equal(await federationAnswers(invite, { ...more, waitMs: 40, inDoubt: false }), false);
  assert.equal(await federationAnswers(inviteOf(X), {}), true);
  assert.equal(await federationAnswers('fed11nonsense', { WebSocketCtor: guardianSockets(() => 'dead').Socket, waitMs: 40 }), true);
  assert.equal(await federationAnswers(undefined, { WebSocketCtor: guardianSockets(() => 'dead').Socket, waitMs: 40 }), true);
  assert.equal(await federationAnswers(inviteOf(X), { WebSocketCtor: class { constructor() { throw new Error('refused by the page\'s policy'); } }, waitMs: 40 }), true);
});

test('kanban #7975: only guardians a verified record names are counted: neither a false list nor an invite with one that is down makes a federation silent', async (t) => {
  const { federationAnswers } = await import('../src/federation-answers.js');
  const { noteInvite, forgetGuardianInvites } = await import('../src/guardian-invites.js');
  t.after(forgetGuardianInvites);
  const ask = async (invite, says) => {
    const G = guardianSockets((f, i) => says[i] ?? 'dead');
    return [await federationAnswers(invite, { WebSocketCtor: G.Socket, waitMs: 40 }), G.made.length];
  };
  const real = inviteOf(X), three = ['dead', 'answers', 'answers', 'answers'];
  const others = inviteForGuardians(X, Array.from({ length: 9 }, (_, i) => ({ url: `wss://g${i + 10}.f${toHex(X).slice(0, 2)}.example/`, peer: i + 10 })));
  const one = inviteForGuardians(X, [{ url: `wss://g0.f${toHex(X).slice(0, 2)}.example/`, peer: 0 }]);
  forgetGuardianInvites(); noteInvite(others);
  assert.deepEqual(await ask(real, three), [false, 13], 'no record read yet: every noted one is asked');
  noteInvite(real, { nominal: 4 });
  assert.deepEqual(await ask(real, three), [true, 4], 'nine that do not exist, named by an invite nobody checked');
  assert.deepEqual(await ask(one, three), [true, 4], 'an invite that names one guardian, and that one down');
  assert.deepEqual(await ask(real, ['dead', 'dead', 'answers', 'answers']), [false, 4], 'its own majority is silent');
  forgetGuardianInvites(); noteInvite(real); noteInvite(one, { nominal: 4 });
  assert.deepEqual(await ask(one, three), [true, 4], 'a record that names one of four says nothing of the others');
  forgetGuardianInvites(); const seven = inviteOf(X, 7), says = ['dead', 'dead', 'answers', 'answers', 'answers', 'answers', 'answers'];
  noteInvite(seven); noteInvite(real, { nominal: 7 });
  assert.deepEqual(await ask(seven, says), [true, 7], 'a record that names four of seven, two of the four down: five of seven answer');
});

// ONE LINE, SHARED: two slices of about 1.1 MB asked for at once, each dropped and asked again after its limit (its bytes so far are lost), as the lock client does it
// `how` the older wallet is read: 'fresh' from nothing, 'point' from a restore point, 'reload' going on from its kept rows on a later page (no row before its first slice)
async function line(t, kbs, afterS, how = 'fresh', asleep = null) {
  const W = await world(t, {}), TIMEOUTS = [45, 45, 75, 105, 135], SLICE = 1100, live = new Map(), out = { most: 0 };
  useSockets(t, guardianSockets(() => 'answers', afterS));   // the guardians answer through the same full line
  const row = (at, n) => two(at) + two(n) + '0000';
  const read = (from) => (invite, fedHex, secret, st, point = 0) => new Promise((ok) => {
    const name = fedHex.slice(0, 2), total = { 81: 40, 82: 20 }[name];
    out[name].began = W.now();
    const kept = new Map(JSON.parse(st.entries())).get('ff0021'); let at = 0;
    if (from === 'join' && kept) at = parseInt(kept.slice(0, 2), 16);
    else { st.put('2f', '01'); st.put('31', '0003010100'); st.put('ff0021', row(0, total)); if (from === 'point') { at = point; st.put('ff0021', row(at, total)); } }
    live.set(name, { st, ok, total, at, next: at, got: new Set(), req: [] });
  });
  Object.assign(W.F.LC, { recover: read('recover'), join: read('join'), recoverFromPoint: read('point') });
  const open = (fed) => { const name = toHex(fed).slice(0, 2); out[name] = {}; const o = W.open(W.M, fed); out[name].o = o; };
  if (how === 'point') W.M.useRestorePoints({ save: async () => true, load: async ({ federation }) => ({ heard: true, point: federation === toHex(X) ? { n: 10, open: [], g: 1, rules: 1 } : null }) });
  open(X);
  if (how === 'reload') { await W.pass(2); live.get('81').st.put('ff0021', row(4, 40)); live.clear(); W.M = await page(); open(X); }
  for (let s = 0; s < 12000; s++) {
    if (s === 5) { W.M.restoreFirst(W.L, Y); open(Y); }
    if (s === asleep?.at) { t.mock.timers.tick(asleep.for * 1000); await settle(); }   // the page slept just before a slice
    await settle(); t.mock.timers.tick(1000); await settle();
    for (const r of live.values()) while (r.req.length < 2 && r.next < r.total) r.req.push({ i: r.next++, got: 0, age: 0, tries: 0 });
    const all = [...live.values()].flatMap((r) => r.req), share = kbs / (all.length || 1); out.most = Math.max(out.most, live.size);
    for (const [name, r] of [...live]) {
      for (const q of r.req) { q.got += share; q.age += 1; if (q.got >= SLICE) r.got.add(q.i); else if (q.age >= TIMEOUTS[Math.min(q.tries, 4)]) { q.got = 0; q.age = 0; q.tries += 1; } }
      r.req = r.req.filter((q) => !r.got.has(q.i));
      while (r.got.has(r.at)) { r.at += 1; r.st.put('ff0021', row(r.at, r.total)); }
      if (r.at >= r.total) { live.delete(name); out[name].readEnd = W.now(); r.ok({ balanceMsat: async () => 0n }); }
    }
    await settle();
    if (!live.size && s > 60) break;
  }
  const seen = (n) => ({ began: out[n].began, readEnd: out[n].readEnd, state: out[n].o.state, at: out[n].o.at });
  return { most: out.most, x: seen('81'), y: seen('82') };
}

// [KB/s, X open no later than, Y open no later than]: measured with this line model and this clock under the rule before kanban #7016, one read after the other
for (const [kbs, xAt, yAt, afterS = 5] of [[30, 3280, 4920], [36, 3040, 4560], [48, 2720, 4080], [50], [74], [200], [30, 3280, 4920, 20], [36, 3040, 4560, 20], [48, 2720, 4080, 20]]) {
  test(`kanban #7016: on a line of ${kbs} KB/s, the guardians' answer ${afterS} s on its way, both wallets open as one after the other, nothing is refused`, async (t) => {
    const r = await line(t, kbs, afterS);
    console.log('  FACTS:', JSON.stringify({ kbs, ...r }));
    assert.deepEqual([r.x.state, r.y.state, r.most], ['open', 'open', 1]);
    assert.ok(r.y.began >= r.x.readEnd, 'the player\'s federation was read beside a healthy read');
    if (xAt) assert.ok(r.x.at <= xAt && r.y.at <= yAt, `open at ${r.x.at} and ${r.y.at} s`);
  });
}

// A READ THAT STARTS IN THE MIDDLE writes where it starts at once: that is no slice, and no measure of its pace
for (const how of ['fresh', 'point', 'reload']) for (const kbs of [30, 36, 48, 74]) {
  test(`kanban #7016: read ${how} on a line of ${kbs} KB/s: a healthy read keeps its turn`, async (t) => {
    const r = await line(t, kbs, 5, how);
    console.log('  FACTS:', JSON.stringify({ how, kbs, ...r }));
    assert.deepEqual([r.x.state, r.y.state, r.most], ['open', 'open', 1]);
  });
}

test('kanban #7016: the player\'s own invite names one guardian of four and that one is down: the whole federation is asked, a dead one holds 60 s', async (t) => {
  t.after(forgetGuardianInvites); noteInvite(inviteOf(Y));
  const W = await world(t, { 81: { slices: 9, everyS: null, guardians: mute }, 82: { slices: 3, everyS: 10, guardians: ['dead', 'answers', 'answers', 'answers'] } });
  W.open(W.M, X); await W.pass(1); W.open(W.M, Y, W.L, inviteOf(Y, 1)); W.M.restoreFirst(W.L, Y);
  await W.pass(LIMIT + 40);
  assert.deepEqual(W.start(Y), [F1]);
});

// ONE QUESTION DOES NOT JUDGE FOR GOOD (kanban #7016): silence counts only when the player's own federation, asked at the same moment, answers.
const mute = ['mute', 'mute', 'mute', 'mute'], answers = ['answers', 'answers', 'answers', 'answers'], refused = ['refused', 'refused', 'refused', 'refused'];
async function turnWorld(t, x, y) {
  const W = await world(t, { 81: { slices: 9, everyS: null, guardians: x }, 82: { slices: 3, everyS: 10, guardians: y } });
  W.open(W.M, X); await W.pass(1); W.open(W.M, Y); W.M.restoreFirst(W.L, Y);
  return W;
}

test('kanban #7016: a page that slept while the guardians were asked has no verdict, and they are asked again', async (t) => {
  const W = await turnWorld(t, mute, answers);
  await W.pass(40); assert.ok(W.asked.made.length > 0, 'nothing was asked');
  W.F.plan['81'].guardians = answers;                         // from here every question would be answered
  for (const s of W.asked.made) s.onclose?.({});              // the sleep cuts the sockets
  t.mock.timers.tick(60_000); await settle(); const woke = W.now();
  await W.pass(LIMIT + 40);
  assert.ok(W.start(Y)[0] >= woke + LIMIT - 1, `the federation that answers was taken for silent: began at ${W.start(Y)} s, woke at ${woke} s`);
});

test('kanban #7016: offline for a moment while the guardians are asked: no verdict, asked again', async (t) => {
  const W = await turnWorld(t, refused, refused);
  await W.pass(42); W.F.plan['81'].guardians = answers; W.F.plan['82'].guardians = answers;
  await W.pass(LIMIT + 40);
  assert.deepEqual(W.start(Y), [LIMIT]);
});

test('kanban #7016: neither federation answers: no verdict, the read keeps its whole limit, asked again each time', async (t) => {
  const W = await turnWorld(t, mute, mute);
  await W.pass(LIMIT + 40);
  assert.deepEqual(W.start(Y), [LIMIT]);
  const rounds = W.asked.made.length / 8;
  assert.ok(rounds >= 3 && rounds <= 5, `${rounds} rounds of questions`);   // one at a time, 20 s after the last one ended
  assert.ok(W.asked.made.every((s) => s.closed), 'a socket left open');
});

test('kanban #7016: the player\'s own federation answers only at the second question: that verdict counts', async (t) => {
  const W = await turnWorld(t, mute, mute);
  await W.pass(60); W.F.plan['82'].guardians = answers;
  await W.pass(LIMIT);
  assert.deepEqual([W.start(Y), W.asked.made.length], [[90], 16]);
});

test('kanban #7016: the player\'s own federation answers only after 6 s (a full line): no verdict, a dead one holds its whole limit', async (t) => {
  const W = await turnWorld(t, mute, answers);
  useSockets(t, guardianSockets((f) => (f === '81' ? 'mute' : 'answers'), (f) => (f === '82' ? 6 : 0)));
  await W.pass(LIMIT + 40);
  assert.deepEqual(W.start(Y), [LIMIT]);
});

// A SHORT SLEEP OF THE PAGE IS NO PACE: the time of a slice counts from the slice before it, not from the waking
for (const kbs of [30, 36]) for (const at of [140, 155, 159, 310, 320]) for (const d of [15, 30]) {
  test(`kanban #7016: on a line of ${kbs} KB/s, the page asleep ${d} s at ${at}: both wallets still open`, async (t) => {
    const r = await line(t, kbs, 5, 'fresh', { at, for: d });
    console.log('  FACTS:', JSON.stringify({ kbs, at, d, ...r }));
    assert.deepEqual([r.x.state, r.y.state, r.most], ['open', 'open', 1]);
  });
}
for (const asleep of [0, 60]) test(`kanban #7016: the page asleep ${asleep} s, the first slice 5 s after it woke, the next ones 120 s apart: a healthy read keeps its turn`, async (t) => {
  const W = await world(t, { 81: { slices: 5, everyS: null, guardians: ['answers', 'answers', 'answers', 'answers'] }, 82: { slices: 3, everyS: 10 } });
  W.open(W.M, X); await W.pass(1); W.M.restoreFirst(W.L, Y); W.open(W.M, Y); await W.pass(100);
  if (asleep) { t.mock.timers.tick(asleep * 1000); await settle(); }
  W.F.plan['81'].wake(5); W.F.plan['81'].everyS = 120;
  await W.pass(540);
  assert.equal(W.F.most.n, 1);
});

for (const where of ['the relay', 'the other copy in this browser']) test(`kanban #7016: a page closed between the first row (0) and the jump to its point from ${where}: the jump is no pace, the later page keeps the turn`, async (t) => {
  const W = await world(t, {}), row = (a) => two(a) + two(40) + '0000', began = {}; let n = 0;
  useSockets(t, guardianSockets(() => 'answers', 5));
  const go = (how) => (inv, fed, sec, st) => new Promise(() => {
    const name = fed.slice(0, 2); began[name] ??= []; began[name].push([how, W.now()]);
    if (name !== '81') return;
    if ((n += 1) === 1) { st.put('2f', '01'); st.put('31', '0003010100'); st.put('ff0021', row(0)); return; }
    let at = 10; st.put('ff0021', row(at));
    const s = () => { at += 1; st.put('ff0021', row(at)); if (at < 20) setTimeout(s, 100000); }; setTimeout(s, 100000);
  });
  Object.assign(W.F.LC, { recover: go('recover'), join: go('join'), recoverFromPoint: go('point') });
  const point = { n: 10, open: [], g: 1, rules: 1 }, relayed = where === 'the relay';
  W.M.useRestorePoints({ save: async () => true, load: async ({ federation }) => ({ heard: true, point: relayed && federation === toHex(X) ? point : null }) });
  const short = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
  if (!relayed) W.L.setItem(`arena.wallet.pocketpoint.${toHex(X).slice(0, 16)}.${short(walletSecretFor(SEED, X))}`, pointText(point));
  W.open(W.M, X); await W.pass(2);
  assert.equal(began['81']?.[0]?.[0], 'point');
  W.M = await page(); W.open(W.M, X); await W.pass(3); W.M.restoreFirst(W.L, Y); W.open(W.M, Y);
  await W.pass(500);
  console.log('  FACTS:', JSON.stringify(began));
  assert.equal(began['82'], undefined);
});
