// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { capOf, BW_CAP } from './lib.mjs';
import { chooseParallel, CFG } from './daily.mjs';
test('owner 2026-12-20: a test page is held to the cap, and a slow link (1.8 MB/s) runs the games one after another', () => {
  assert.equal(BW_CAP, 300000);
  assert.deepEqual(capOf(300000), { offline: false, latency: 0, downloadThroughput: 300000, uploadThroughput: 150000 });
  assert.equal(chooseParallel(1800000, { ...CFG, parallel: true }).parallel, false);
});
