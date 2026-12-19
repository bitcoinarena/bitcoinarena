// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5405: FAUCET_BOUNTY_SETTLE_MS sets the bounty settle interval only to a whole number of ms a timer can hold; zero, text and values
// past the timer range (which Node turns into a 1 ms interval) keep the 60 s default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bountySettleMs } from '../src/faucet.js';

test('faucet-settle-ms-5405: the settle interval takes a positive whole ms within the timer range, else 60000', () => {
  for (const [raw, ms] of [[undefined, 60000], ['', 60000], ['3000', 3000], ['1', 1], ['2147483647', 2147483647]]) assert.equal(bountySettleMs(raw), ms, `${raw}`);
  for (const raw of ['0', '-5', 'abc', '1e3', '3000.5', ' 3000', '2147483648', '99999999999']) assert.equal(bountySettleMs(raw), 60000, raw);
});
