// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { netKey, netAdd, netSummary } from './lib.mjs';
import { readable } from './daily.mjs';
test('#6024: bytes are counted per source and summed for the verdict', () => {
  const acc = { http: 0, ws: 0, by: new Map() };
  netAdd(acc, netKey('https://seat3.testnet.bitcoinarena.io/headers?from=1'), 1048576);
  netAdd(acc, netKey('https://seat5.testnet.bitcoinarena.io/price-samples?round=ab'), 90112);
  netAdd(acc, 'ws:' + netKey('https://guardian1.example/'), 2097152, true);
  const s = netSummary(acc);
  assert.equal(s.totalKB, 3160); assert.equal(s.wsKB, 2048);
  assert.deepEqual(s.top, ['ws:guardian1/ 2048KB', 'seat3/headers?from 1024KB', 'seat5/price-samples 88KB']);
  assert.equal(readable('#5112 22:00:00Z 9s BYTES ' + JSON.stringify(s)), 'downloaded 3.1 MB (websockets 2048 KB); most from ws:guardian1/ 2048KB, seat3/headers?from 1024KB, seat5/price-samples 88KB');
});

test('kanban #6024: a whole /headers read and a delta read are counted apart', () => {
  assert.equal(netKey('https://seat3.testnet.bitcoinarena.io/headers'), 'seat3/headers full');
  assert.equal(netKey('https://seat3.testnet.bitcoinarena.io/headers?from=167500'), 'seat3/headers?from');
  assert.equal(netKey('https://seat3.testnet.bitcoinarena.io/price-samples?since=1'), 'seat3/price-samples');
});
