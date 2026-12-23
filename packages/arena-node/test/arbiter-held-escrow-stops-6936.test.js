// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: the arbitration service stopped at each step between a slash that pays nobody and the player paid from its escrow, then run again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

// the nth call of `method` in the run; a slash is the first transaction sent, the escrow's spend the second
const nth = (n, method, when, match = () => true) => (s) => { let seen = 0; return { stop: (m, params, at) => m === method && at === when && match(params, s.chain) && ++seen === n }; };
// the slash's escrow is asked for with the mempool before the claim is kept, and without it by the pay-out right after
const escrow = (mempool) => ([txid, , withMempool], chain) => chain.isSent(txid) && withMempool === mempool;
const STEPS = {
  'the slash recorded, not sent': nth(1, 'sendrawtransaction', 'before'),
  'the slash sent, no answer': nth(1, 'sendrawtransaction', 'after'),
  'the slash kept, the claim not': nth(1, 'gettxout', 'before', escrow(true)),
  'the claim kept, the escrow not spent': nth(1, 'gettxout', 'before', escrow(false)),
  'the escrow\'s spend sent, no answer': nth(2, 'sendrawtransaction', 'after'),
  'paid, no answer': () => ({ stopTool: { mode: 'pay', when: 'after' } }),
};
test('the service stopped at any step pays the same, once', { concurrency: true, timeout: 110000 }, async (t) => {
  await Promise.all([
    ...Object.entries(STEPS).map(([step, how]) => t.test(step, async (t2) => {
      const s = await stage(t2, { listed: of(accused[2], 'pays', 'below') });
      await s.run(how(s));
      await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
    })),
    t.test('a paying slash sent, no answer: the proof of another signer read ahead of it does not pay the loss again', async (t2) => {
      const s = await stage(t2, { listed: of(accused[4], 'pays') });
      await s.run(nth(1, 'sendrawtransaction', 'after')(s));
      s.listed = [...of(accused[3], 'pays'), ...s.listed];
      await s.run();
      assert.deepEqual([s.paid().A, s.paid().others, s.slashes().length], [PAID.A, 0, 2], s.out);
    }),
  ]);
});
