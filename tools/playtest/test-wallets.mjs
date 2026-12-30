// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5993: stored test wallets per game and player; one player keeps making a new wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletEnv } from './daily.mjs';
test('stored words are used, missing ones are kept, the fresh player makes a new wallet', () => {
  const W = { 'updown-paid': { A: 'w1 w2', B: 'w3 w4' }, 'rps-paid': { B: 'w5' } };
  assert.deepEqual(walletEnv('updown-paid', W, '/n', ['rps-paid:A'], '1000'), { MINBAL: '1000', WORDS_A: 'w1 w2', WORDS_B: 'w3 w4' });
  assert.deepEqual(walletEnv('rps-paid', W, '/n', ['rps-paid:A'], '1000'), { MINBAL: '1000', WORDS_B: 'w5' });
  assert.deepEqual(walletEnv('opr-free', W, '/n', ['rps-paid:A'], '1000'), { MINBAL: '1000', KEEP_WORDS_A: '/n/opr-free-A.words', KEEP_WORDS_B: '/n/opr-free-B.words' });
});
