// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOLD-INVOICE PATH IS GONE, NOT RENAMED (§23.6, RULED 2026-09-22 22:59; cut 6b RULED 2026-09-24: "Delete the
// hold vocabulary from payout.js. lock-settlement.js takes settle-or-refund from a federation-only function with the
// same outputs ... comments that name THRESHOLD_LN. No decode-only label. An old round that names it stays invalid.").
//
// A lock has three ends of its own, and they are the federation's: CLAIM (a loser's lock claimed into the settlement),
// RETURN (a qualifier's lock forfeited back to its refund key) and EXPIRE (a VOID - nobody acts, and the lock refunds at
// its expiry). arena-protocol/src/lock-action.js holds them.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('a lock has three ends of its own - CLAIM, RETURN, EXPIRE - and the settle-or-refund split is the federation\'s', async () => {
  let m = null;
  try { m = await import('../src/lock-action.js'); } catch (e) { m = { missing: e.message }; }
  assert.equal(m.missing, undefined, `arena-protocol/src/lock-action.js: ${m.missing}`);
  assert.deepEqual(m.LOCK_ACTIONS, ['CLAIM', 'RETURN', 'EXPIRE']);
  assert.equal(typeof m.lockAction, 'function');
  assert.equal(typeof m.lockActions, 'function');
});
