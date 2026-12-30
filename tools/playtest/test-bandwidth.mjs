// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { chooseParallel, CFG } from './daily.mjs';
const cfg = { ...CFG, parallel: true, parallelMinBps: 500000 };
test('owner 2026-12-20: a slow link runs the games one after another, a fast one at once', () => {
  assert.equal(chooseParallel(41000, cfg).parallel, false);
  assert.equal(chooseParallel(0, cfg).parallel, false);
  assert.equal(chooseParallel(5000000, cfg).parallel, true);
  assert.equal(chooseParallel(5000000, { ...cfg, parallel: false }).parallel, false);
});
