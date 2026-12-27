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
