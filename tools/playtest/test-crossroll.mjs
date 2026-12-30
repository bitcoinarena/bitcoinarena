// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { crossedRoll, afterRun } from './daily.mjs';
test('a step a seat restart ran across does not count as red', () => {
  assert.equal(crossedRoll([1, 2, 3], [1, 2, 3]), false);
  assert.equal(crossedRoll([1, 2, 3], [1, 9, 3]), true);
  assert.equal(crossedRoll([1, 2, 3], [1, null, 3]), false, 'a slow answer is no restart');
  assert.equal(crossedRoll([1, null, 3], [1, 2, 3]), false);
  const st = afterRun({}, { names: null, atMs: 1, endMs: 2, steps: [{ name: 'rps-paid', ok: false, void: true }, { name: 'nextblock-paid', ok: false }] });
  assert.deepEqual(st.red, ['nextblock-paid']);
});
