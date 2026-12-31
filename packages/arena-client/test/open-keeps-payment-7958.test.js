// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// OPENING NEVER THROWS A PAYMENT AWAY (kanban #7958): a kept wallet of a seed marked to recover, never recovered here, is emptied and
// recovered - but not while a Lightning payment out of it runs: its running step alone holds what brings the sats back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPlayerWallet, walletSecretFor, walletStoreFor, markSeedRecover, seedRecovers } from '../src/page-lock.js';
import { sha256, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); },
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, map: m }; };
const SEED = 'c0'.repeat(32), FED = 'f0'.repeat(32), OP = 'ab'.repeat(32);
const RUNNING = `a1${OP}000084${OP}00`;
const NAME = `${FED.slice(0, 16)}.${toHex(sha256(walletSecretFor(fromHex(SEED), fromHex(FED)))).slice(0, 16)}`;

test('a kept, marked, never recovered wallet with a payment out is opened as it is; recovered once the payment has ended', async () => {
  const L = store();
  L.setItem(`arena.ledger.${FED}`, '[]');
  const wallet = () => walletStoreFor(L, fromHex(FED), walletSecretFor(fromHex(SEED), fromHex(FED)));
  const s = wallet();
  for (const k of ['2f', '31', RUNNING]) s.put(k, '00'.repeat(20));
  markSeedRecover(L, SEED);
  const keys = () => JSON.parse(wallet().entries()).map(([k]) => k).sort();
  const open = async () => {
    const calls = [], client = { balanceMsat: async () => '0' };
    const LockClient = { join: async () => { calls.push('join'); return client; }, recover: async () => { calls.push('recover'); return client; } };
    await openPlayerWallet({ federationId: fromHex(FED), invite: 'fed1x', seed: fromHex(SEED), LockClient, storage: L, joinWaitMs: 2000 });
    return calls;
  };
  assert.deepEqual(await open(), ['join'], 'opened as kept');
  assert.deepEqual(['2f', '31', RUNNING].filter((k) => !keys().includes(k)), [], 'every row stays, the running payment with them');
  assert.equal(L.getItem(`arena.wallet.recovered.${NAME}`), null, 'not noted as recovered');
  assert.equal(seedRecovers(L, fromHex(SEED)), true, 'the mark stays');
  assert.equal(L.getItem(`arena.walletstale.${NAME}.joined`), null, 'no copy: nothing was emptied');
  wallet().remove(RUNNING);   // the payment has ended
  assert.deepEqual(await open(), ['recover'], 'recovered as before');
  const copy = JSON.parse(L.getItem(`arena.walletstale.${NAME}.joined`)).rows.map(([k]) => k);
  assert.deepEqual(['2f', '31'].filter((k) => !copy.includes(k)), [], 'what it held is kept beside it');
  assert.equal(keys().includes('2f'), false, 'and the store emptied for the recovery');
});
