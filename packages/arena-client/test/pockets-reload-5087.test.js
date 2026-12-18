// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5087: the frame's pockets kept over a reload - round, amount, state, ticket, paid, close; never notes; a day past close dropped
import test from 'node:test';
import assert from 'node:assert/strict';
import { savePockets, loadPockets, WALLET_POCKETS_KEY } from '../src/wallet-frame.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const NOW = 1_800_000_000_000;

test('#5087 saved and loaded again: the same pockets, BigInts back, no notes', () => {
  const s = mem(), a = 'aa'.repeat(32), b = 'bb'.repeat(32);
  const p = new Map([[a, { round: a, amountMsat: 120000n, state: 'funded', ticketId: 'cc'.repeat(32), paidMsat: 5000n, closeMs: NOW + 1000, ecash: 'secret' }],
    [b, { round: b, amountMsat: 90000n, state: 'returned', ticketId: null, paidMsat: 0n, closeMs: NOW - 1000 }]]);
  assert.equal(savePockets(s, p), true);
  assert.doesNotMatch(s.m.get(WALLET_POCKETS_KEY), /secret|ecash/);
  const back = loadPockets(s, NOW);
  assert.equal(back.size, 2);
  assert.deepEqual(back.get(a), { round: a, amountMsat: 120000n, state: 'funded', ticketId: 'cc'.repeat(32), paidMsat: 5000n, closeMs: NOW + 1000 });
  assert.equal(back.get(b).state, 'returned');
});

test('#5087 a funding cut short comes back as funded; old, malformed and foreign rows are dropped', () => {
  const s = mem();
  s.setItem(WALLET_POCKETS_KEY, JSON.stringify([
    { round: 'aa'.repeat(32), amountMsat: '0', state: 'funding', paidMsat: '0', closeMs: NOW + 1 },
    { round: 'bb'.repeat(32), amountMsat: '1', state: 'funded', paidMsat: '0', closeMs: NOW - 2 * 86400000 },
    { round: 'nothex', amountMsat: '1', state: 'funded', paidMsat: '0', closeMs: NOW + 1 },
    { round: 'cc'.repeat(32), amountMsat: '1', state: 'stolen', paidMsat: '0', closeMs: NOW + 1 }]));
  const back = loadPockets(s, NOW);
  assert.deepEqual([...back.keys()], ['aa'.repeat(32)]);
  assert.equal(back.get('aa'.repeat(32)).state, 'funded');
  s.setItem(WALLET_POCKETS_KEY, '{broken');
  assert.equal(loadPockets(s, NOW).size, 0);
});
