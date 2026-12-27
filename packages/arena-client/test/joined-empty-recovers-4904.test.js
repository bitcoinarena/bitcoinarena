// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4904 (after #4903): a browser that signed in before the #4903 fix joined the wallet of the signed-in seed empty and keeps that store. With
// the seed now marked to recover, the kept store was only "reopened" - 0 sat for good, while the federation held the seed's notes (measured
// 2026-12-14: account t4903d's 3,000 sat came back at 5 s in a fresh browser; a browser holding an empty-joined store never asked). A kept wallet of a
// seed marked to recover that this browser never recovered is recovered once, its old rows kept beside it; never again after that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPlayerWallet, walletStoreFor, walletSecretFor, markSeedRecover } from '../src/page-lock.js';

const fed = new Uint8Array(32).fill(0x4d), seed = new Uint8Array(32).fill(0x59);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const toHex = (b) => Buffer.from(b).toString('hex');
function tab() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}
function lockClient() {
  const calls = [];
  const client = () => ({ balanceMsat: async () => 0n });
  return { calls, LC: { join: async () => { calls.push('join'); return client(); }, recover: async (i, f, s, st) => { calls.push('recover'); st.put('2f', 'c0'); st.put('31', '00'); st.put('recovered-row', 'r'); return client(); } } };
}
const open = (storage, LC, steps = []) => openPlayerWallet({ federationId: fed, invite: INVITE, seed, LockClient: LC, storage, onStep: (x) => steps.push(x) });
const storeOf = (storage) => walletStoreFor(storage, fed, walletSecretFor(seed, fed));

test('kanban #4904: a kept wallet joined empty before is recovered once from the federation, its old rows kept beside it', async () => {
  const L = tab();
  storeOf(L).put('client', 'joined-empty');            // what a browser that signed in before #4903 keeps
  markSeedRecover(L, toHex(seed));                       // the #4903 mark of the signed-in seed
  const a = lockClient(), steps = [];
  await open(L, a.LC, steps);
  assert.deepEqual(a.calls, ['recover'], 'recovered, not reopened');
  assert.match(steps[0], /joined empty here before - recovering it from the federation once/);
  const aside = [...L.m.keys()].find((k) => k.startsWith('arena.walletstale.') && k.endsWith('.joined'));
  assert.ok(aside, 'the old rows are kept beside it');
  assert.match(L.getItem(aside), /joined-empty/);
  await new Promise((r) => setImmediate(r));
  const b = lockClient();
  // another page load (no wallet open in memory): the recovered store reopens, never recovered again
  const L2 = { ...L, get length() { return L.m.size; } };
  await open(L2, b.LC);
  assert.deepEqual(b.calls, ['join']);
});

test('kanban #4904: a seed not marked to recover, or a wallet with a deposit still being claimed, is reopened as kept', async () => {
  const L = tab();
  storeOf(L).put('client', 'kept');
  const a = lockClient();
  await open(L, a.LC);
  assert.deepEqual(a.calls, ['join'], 'a seed this browser made: its store is the wallet');
  const P = tab();
  storeOf(P).put('client', 'kept');
  markSeedRecover(P, toHex(seed));
  P.setItem('arena.deposit.pending.' + toHex(fed), JSON.stringify([{ operation: 'op1' }]));
  const b = lockClient();
  await open(P, b.LC);
  assert.deepEqual(b.calls, ['join'], 'the claim lives in the kept store: recovered on a later open');
});
