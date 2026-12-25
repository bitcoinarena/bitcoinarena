// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a slash for an offence that pays no player takes the bond at once, and a player owed from the same bond by a proof that still waits is paid
// from its escrow all the same, whichever of the two is read first and however late the paying one comes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('a player owed from a bond that an offence paying nobody took first has what the paying slash would have paid, once', { concurrency: true, timeout: 110000 }, async (t) => {
  await Promise.all([
    t.test('the paying proof alone: what every case here is held against', async (t2) => {
      const s = await stage(t2, { listed: of(accused[0], 'pays') });
      await s.run();
      assert.deepEqual(s.paid(), PAID, s.out);
    }),
    t.test('the proof waits for the round, and is read after the other', async (t2) => {
      const [a] = accused, s = await stage(t2, { listed: of(a, 'pays', 'below'), silent: 4, mineOnSend: false });
      await s.run();
      assert.deepEqual(s.slashes(), [a.below], 'the slash is posted at once');
      s.chain.mine();
      await s.run();
      assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.below], NOTHING], s.out);
      s.silent = 0;
      await s.run();
      assert.deepEqual(s.paid(), PAID, s.out);
      assert.equal(s.state().handled[a.pays].paidFrom, a.below);
      s.chain.mine();
      await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], 'a further run pays nothing more');
    }),
    t.test('the proof waits for the round, and is read before the other', async (t2) => {
      const [a] = accused, s = await stage(t2, { listed: of(a, 'pays', 'above'), silent: 4 });
      await s.run();
      assert.deepEqual([s.slashes(), s.held().length, s.paid()], [[a.above], 1, NOTHING], s.out);
      s.silent = 0;
      await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
    }),
    t.test('every seat answers and the paying proof is read first: its own slash takes the bond', async (t2) => {
      const [a] = accused, s = await stage(t2, { listed: of(a, 'pays', 'above') });
      await s.run();
      assert.deepEqual([s.paid(), s.slashes()], [PAID, [a.pays]], s.out);
    }),
  ]);
});
