// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Forfeit, markLockFate, LOCK_FATE } from '../src/forfeit.js';
import { LockSettlement } from '../src/settlement.js';
import { Round } from '../src/round.js';

for (const [Module, methods] of [
  [Forfeit, ['putLockFate']],
  [LockSettlement, ['putLockFate', 'putSettlementTxid', 'putScopedSettlementTxid', 'putSettleRetry', 'putLockSettlementShares', 'putFedLockSplit']],
]) {
  for (const method of methods) test(`#4947 ${Module.name} requires ${method}`, () => {
    const store = Object.create(Round.prototype, { [method]: { value: undefined } });
    assert.throws(() => new Module(store), new RegExp(method));
  });
}

test('#4947 a missing fate writer never acknowledges an unwritten claim', () => {
  assert.throws(() => markLockFate({}, { outpoint: 'a:0', roundId: new Uint8Array(32), state: LOCK_FATE.CLAIMING }), /putLockFate/);
});
