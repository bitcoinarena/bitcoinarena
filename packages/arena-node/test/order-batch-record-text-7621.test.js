// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7621: a batch record's k, leader and leaderSig are compared as text, so a dishonest leader could name them inside lists. An honest seat kept and
// served them so, and since #6739 a peer that reads JSON nested too deep takes nothing of that seat's answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderBook } from '../src/order-batch.js';

test('#7621 a kept batch record holds its k, leader and leaderSig as the text they were checked as, an honest one byte for byte', () => {
  const leader = 'ab'.repeat(32), leaderSig = 'cd'.repeat(64), deep = (v, n) => { for (let i = 0; i < n; i++) v = [v]; return v; };
  for (const k of [7, '7']) {
    const honest = { k, orders: [], cancels: [], sells: [], leader, leaderSig };
    assert.equal(JSON.stringify(OrderBook.canonicalRecord(honest)), JSON.stringify(honest));
  }
  const kept = OrderBook.canonicalRecord({ k: deep('7', 40), orders: [], leader: deep(leader, 40), leaderSig: deep(leaderSig, 40) });
  assert.deepEqual(kept, { k: '7', orders: [], cancels: [], sells: [], leader, leaderSig });
  assert.ok(!('leaderSig' in OrderBook.canonicalRecord({ k: 7, orders: [], leader })));
});
