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
import { openPlayerWallet, walletStoreFor, walletSecretFor, markSeedRecover } from '../src/page-lock.js';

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
async function world(t, plan) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000_000 });
  const L = tab(); markSeedRecover(L, toHex(SEED));
  const F = federations(plan), t0 = Date.now(), now = () => Math.round((Date.now() - t0) / 1000);
  const open = (M, fed, storage = L) => {
    const o = { state: 'waiting', at: null, steps: [] };
    M.openPlayerWallet({ federationId: fed, invite: INVITE, seed: SEED, LockClient: F.LC, storage, onStep: (s) => o.steps.push(s) }).then((w) => { o.state = 'open'; o.at = now(); o.wallet = w; }, (e) => { o.state = 'refused'; o.at = now(); o.error = e; });
    return o;
  };
  const pass = async (s) => { await settle(); for (let i = 0; i < s; i++) { t.mock.timers.tick(1000); await settle(); } };
  const start = (f) => F.began(f).map((e) => e.s - t0 / 1000);
  return { L, F, M: await page(), open, pass, now, start };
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
