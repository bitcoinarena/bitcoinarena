// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { pickNext } from './daily.mjs';
const all = ['rps-paid', 'updown-paid', 'nextblock-paid', 'opr-free'];
test('owner 2026-12-20: Up or Down runs when its window has room, else the other games go first', () => {
  assert.equal(pickNext(['updown-paid', 'nextblock-paid', 'opr-free'], 152000), 'nextblock-paid');
  assert.equal(pickNext(['updown-paid', 'nextblock-paid', 'opr-free'], 700000), 'updown-paid');
  assert.equal(pickNext(all, 700000), 'updown-paid');   // room now: Up or Down at once
  assert.equal(pickNext(all, 100000), 'rps-paid');
  assert.equal(pickNext(['updown-paid'], 100000), 'updown-paid');   // the last one waits inside its own step
  assert.equal(pickNext(['updown-paid', 'opr-free'], null), 'updown-paid');
});
