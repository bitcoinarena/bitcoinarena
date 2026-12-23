// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a state file that was lost or put back from an older copy, and a slash the mempool dropped, pay nobody twice and forget nobody the chain still shows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, LOSS } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('a lost or an old state file', { concurrency: true, timeout: 110000 }, async (t) => {
  // the second signer's proof sorts before the first's: read in that order it would be paid the loss the first bond paid already
  const a = () => accused[4], second = () => of(accused[3], 'pays');
  await Promise.all([
    t.test('lost while the escrow is held: the player is paid', async (t2) => {
      const s = await stage(t2, { listed: of(a(), 'pays', 'below'), silent: 4 });
      await s.run();
      s.loseState(); s.silent = 0;
      await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
    }),
    ...['from the held escrow', 'by the paying slash'].map((how, i) => t.test(`lost after the player was paid ${how}: another signer's bond does not pay the loss again`, async (t2) => {
      const mine = of(a(), 'pays', ...(i ? [] : ['below'])), s = await stage(t2, { listed: mine });
      await s.run();
      assert.deepEqual(s.paid(), PAID, s.out);
      s.loseState();
      s.listed = [...mine, ...second()];
      await s.run();
      assert.match(s.out, /"alert":"its escrow is spent and this state does not say for whom/);
      assert.deepEqual([s.paid().A, s.slashes().length], [LOSS, 2], s.out);
    })),
    t.test('lost after the player was paid and another signer\'s slash was mined, its escrow not paid out yet: that escrow pays the reserves', async (t2) => {
      const mine = of(a(), 'pays', 'below'), s = await stage(t2, { listed: mine });
      await s.run();
      s.listed = [...mine, ...second()];
      await s.run({ stop: (method, _params, when) => method === 'sendrawtransaction' && when === 'after' });
      s.loseState();
      await s.run();
      assert.deepEqual([s.paid().A, s.paid().reserves > PAID.reserves, s.slashes().length], [LOSS, true, 2], s.out);
    }),
    t.test('an old copy, from while the escrow was held, put back after the player was paid', async (t2) => {
      const s = await stage(t2, { listed: of(a(), 'pays', 'below'), silent: 4 });
      await s.run();
      s.keepCopy(); s.silent = 0;
      await s.run();
      assert.deepEqual(s.paid(), PAID, s.out);
      s.putBackCopy();
      s.listed = [...s.listed, ...second()];
      await s.run();
      assert.deepEqual([s.paid().A, s.slashes().length], [LOSS, 2], s.out);
    }),
  ]);
});

test('a slash the mempool dropped: the paying proof takes the bond as its own, and is paid from the first slash when a peer\'s miner took that one', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'pays', 'above'), silent: 4, mineOnSend: false });
  await s.run();
  const theirs = s.chain.forget(); s.silent = 0;
  await s.run();
  assert.deepEqual(s.slashes(), [a.above, a.pays], s.out);
  s.chain.mine(1, { theirs });
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
});
