// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a slash for an offence that pays no player takes the bond at once, and a player owed from the same bond by a proof that still waits is paid
// from its escrow all the same, whichever of the two is read first and however late the paying one comes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';
import { SLASH_HOLD_S } from '../src/arbiter.js';

let round, accused, stage, close;
before(async () => { ({ round, accused, stage, close } = await heldEscrow()); });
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
      const [held] = s.held();
      assert.deepEqual([held?.slash, held?.waitsFor, held?.sats], [a.below, [a.pays], '998000'], s.out);
      assert.equal(Date.parse(held.until) / 1000, Math.floor(Number(round.contract.committeeTimeMs) / 1000) + SLASH_HOLD_S);
      assert.deepEqual(s.paid(), NOTHING);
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

test('a paying proof that comes late', { concurrency: true, timeout: 110000 }, async (t) => {
  const late = async (t2, mineOnSend) => {
    const a = accused[1], s = await stage(t2, { listed: of(a, 'below'), mineOnSend });
    await s.run();
    s.listed = of(a, 'below', 'pays');
    return { a, s };
  };
  await Promise.all([
    t.test('after the slash was posted: its players are paid from the escrow', async (t2) => {
      const { s } = await late(t2, false);
      s.chain.mine();
      await s.run();
      assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
    }),
    t.test('after the escrow was paid out: it is closed, and the reason says so', async (t2) => {
      const { a, s } = await late(t2, true), first = s.paid();
      assert.deepEqual([first.A, first.reserves > PAID.reserves], [0, true], s.out);
      await s.run();
      assert.match(s.state().handled[a.pays].why, /paid out before this proof was complete/);
      assert.deepEqual([s.paid(), s.slashes().length], [first, 1]);
    }),
  ]);
});
