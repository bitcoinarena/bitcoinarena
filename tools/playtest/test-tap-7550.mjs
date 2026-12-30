// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The tap on a stake tile (kanban #7550): only for the price that stands on it, and again when the tile asks.
import test from 'node:test'; import assert from 'node:assert/strict';
import { tapper, asksTap } from './tap.mjs';

const page = (clicks) => ({ locator: () => ({ first: () => ({ click: async () => { clicks.push(1); } }) }) });
test('#7550 the first tap waits for the price on the tile', async () => {
  const clicks = [], said = [], states = [{ price: null, says: '', wallet: 0 }, { price: null, says: '', wallet: 0 }, { price: 100, says: '', wallet: 3000 }];
  let reads = 0;
  const T = tapper({ page: page(clicks), name: 'x', tag: 'C', log: (...a) => said.push(a.join(' ')), read: async () => states[Math.min(reads++, 2)], stepMs: 1 });
  await T.first();
  assert.equal(clicks.length, 1); assert.equal(T.taps, 1); assert.equal(reads, 3); assert.ok(said.some((l) => /price 100 stands/.test(l)));
});
test('#7550 it taps again only when the tile asks, not at once again, and says each change once', async () => {
  const clicks = [], said = []; let state = { price: 100, says: '', wallet: 3000 }, t = 100000;
  const T = tapper({ page: page(clicks), name: 'x', tag: 'A', log: (...a) => said.push(a.join(' ')), read: async () => state, now: () => t, againMs: 10000, stepMs: 1 });
  await T.first(); await T.step(); assert.equal(T.taps, 1);
  state = { price: 100, says: 'A round costs 100 sat. Tap to play.', wallet: 3000 };
  await T.step(); assert.equal(T.taps, 1, 'just tapped'); t += 10000; await T.step(); assert.equal(T.taps, 2); await T.step(); assert.equal(T.taps, 2);
  assert.equal(said.filter((l) => /TILE SAYS/.test(l)).length, 2);
});
test('#7550 the words that ask for a tap', () => {
  for (const w of ['Tap to play.', 'Tap to try again', 'Tap again to play the next one.']) assert.equal(asksTap(w), true, w);
  for (const w of ['Opening the game', '', 'Waiting for the other player']) assert.equal(asksTap(w), false, w);
});
