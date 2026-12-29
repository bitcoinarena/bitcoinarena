// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5087: the frame's pockets kept over a reload - round, amount, state, ticket, paid, close; never notes; a day past close dropped
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { savePockets, loadPockets, pocketLedger, WALLET_POCKETS_KEY } from '../src/wallet-frame.js';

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

test('#7622 more pockets than are kept: the one in play and every round still open come back, the oldest that are over go', () => {
  const s = mem(), all = new Map(), hex = (i) => i.toString(16).padStart(64, '0');
  for (let i = 0; i < 300; i++) all.set(hex(i), { round: hex(i), amountMsat: 1000n, state: i < 290 ? 'spent' : 'funded', ticketId: hex(9000 + i), paidMsat: 0n, closeMs: NOW + (i - 289) * 60000 });
  savePockets(s, all); const back = loadPockets(s, NOW);
  assert.equal(back.size, 256); assert.deepEqual([...back.keys()], [...all.keys()].slice(44)); assert.equal(back.get(hex(299)).state, 'funded');
  for (const p of all.values()) p.closeMs = NOW + 60000;   // all still open: none is given up
  savePockets(s, all); assert.equal(loadPockets(s, NOW).size, 300);
});

test('#7622 more pockets in a day than are kept: the one in play is there after the reload, wherever it stands; the others are over (an open one always stays)', () => {
  const hex = (n) => n.toString(16).padStart(64, '0'), row = (n, state) => [hex(n), { round: hex(n), amountMsat: 120000n, state, ticketId: hex(n), paidMsat: 0n, closeMs: state === 'funded' ? NOW + 1000 : NOW - 1000 }];
  for (const at of [0, 150, 400]) {
    const s = mem();
    savePockets(s, new Map(Array.from({ length: 401 }, (_, i) => row(i, i === at ? 'funded' : 'spent'))));
    const back = loadPockets(s, NOW);
    assert.equal(back.size, 256);
    assert.equal(back.get(hex(at)) && back.get(hex(at)).state, 'funded', `the pocket in play at place ${at}`);
    if (at !== 400) assert.ok(back.has(hex(400)), 'and the newest of the others');
  }
});

test('#7126 a reload while the seats are still being asked leaves the round free; once the notes may have left it stays funded', () => {
  const a = 'aa'.repeat(32), row = new Map([[a, { round: a, amountMsat: 0n, state: 'funding', paidMsat: 0n, closeMs: NOW + 1000 }]]);
  const load = (rec) => { const s = mem(), l = pocketLedger(s, { now: () => NOW }); savePockets(s, row); if (rec) l.set('cc'.repeat(32), { at: NOW, ...rec }); return loadPockets(s, NOW, l).get(a); };
  assert.equal(load(null), undefined, 'nothing left the wallet: the round can be entered');
  assert.equal(load({ state: 'asked' }), undefined, 'a ticket was asked for, nothing left the wallet');
  assert.equal(load({ state: 'unsent', round: a }), undefined);
  assert.equal(load({ state: 'funding', round: 'bb'.repeat(32) }), undefined, 'another round is no word about this one');
  assert.equal(load({ state: 'funding', round: a }).state, 'funded', 'the notes may have left');
  assert.equal(load({ state: 'funded', round: a }).state, 'funded');
  assert.match(readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8'), /loadPockets\(store, Date\.now\(\), pocketLedger\(store\)\)/, 'the wallet page hands its ledger in');
});
