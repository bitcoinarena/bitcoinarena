// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 g6s0x1-differ-play-7 (kanban #6135): the player posts his entry and locks to seat 0 only and his first mark at once after it. Seat 0
// hands the mark on (server.js forwardFirstMark) before the six others hold the entry; each answers 404 'this signer node holds no such entry',
// seat 0 records 'refused' - a seat that was up and refused an on-time first mark - and does not offer it again. Then he walks away.
// SAFE: a walk-away is the player's own act (§15): the committee signs it FAILED, as it does in the control (-8), where the only difference
// is that the entry reached every seat before the mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walkAway } from './first-mark-before-entry-lib.js';

test('a walk-away is signed FAILED by the committee although its first mark reached the peers before the entry (404)', { timeout: 170000 }, async () => {
  const facts = await walkAway([0]);
  console.log('  FACTS differ-7 (entry at seat 0 only):', JSON.stringify(facts));
  assert.ok(facts.setup.holdEntry.every((x) => x === 1) && facts.setup.stakeSeen.every((x) => x === 1), `setup: the relay brought entry and locks to every seat: ${JSON.stringify(facts.setup)}`);
  assert.ok(facts.signedFailed >= 5, `${facts.signedFailed} of 7 seats signed the walk-away FAILED, 5 needed: ${JSON.stringify(facts)}`);
});
