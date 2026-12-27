// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: the escrow of a slash that pays nobody is held 30 days whether or not a proof is known that would pay from it, so the accused gains nothing by being quick.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING, ALL_TO_RESERVES } from './arbiter-held-escrow-fixture.js';
import { SLASH_HOLD_S } from '../src/arbiter.js';

const DAY = 24 * 3600;
let round, accused, stage, close;
before(async () => { ({ round, accused, stage, close } = await heldEscrow()); });
after(() => close());

test('the paying proof is listed for the first time ten days after the slash: its player has the loss, and no block after the census is read for its headers', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  const [held] = s.held();
  assert.deepEqual([held?.slash, held?.sats, s.paid()], [a.below, '998000', NOTHING], s.out);
  assert.equal(Date.parse(held.until) / 1000, Math.floor(Number(round.contract.committeeTimeMs) / 1000) + SLASH_HOLD_S);
  s.chain.mine(150, { afterS: 10 * DAY });
  s.listed = of(a, 'below', 'pays'); s.chain.reads.clear();
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held().length], [PAID, 1, 0], s.out);
  assert.equal(s.state().handled[a.pays].paidFrom, a.below);
  const again = [...s.chain.reads].filter(([h, n]) => h > round.contract.censusHeight && n > 1);
  assert.deepEqual(again, [], 'each is read once, for the slashes in it');
});

test('after 30 days the escrow goes to the reserves, and a proof that comes then is closed with the reason said', { timeout: 110000 }, async (t) => {
  const a = accused[1], s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  s.chain.mine(1, { afterS: SLASH_HOLD_S - 1 });
  await s.run();
  assert.deepEqual([s.held().length, s.paid()], [1, NOTHING], `a second before the end it is held:\n${s.out}`);
  s.chain.mine(1, { afterS: 1 });
  await s.run();
  const all = { ...NOTHING, reserves: ALL_TO_RESERVES };
  assert.deepEqual([s.held().length, s.paid()], [0, all], s.out);
  assert.match(s.out, /"escrowHoldEnded"/);
  s.listed = of(a, 'below', 'pays');
  await s.run();
  assert.match(s.state().handled[a.pays].why, /paid out before this proof was complete/);
  assert.deepEqual([s.paid(), s.slashes().length], [all, 1]);
});
