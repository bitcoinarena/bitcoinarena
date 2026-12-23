// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a held escrow is known again after the state file was lost, from a state file of an older arbiter, and after the mempool dropped its slash.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('lost while the escrow is held: it is known with no proof listed, and 29 days later its player is paid', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  s.loseState(); s.listed = []; s.chain.mine(150, { afterS: 29 * 24 * 3600 });
  await s.run();
  const [held] = s.held();
  assert.deepEqual([held?.slash, held?.sats, s.paid()], [a.below, '998000', NOTHING], s.out);
  assert.match(held.why, /does not hold that slash/);
  s.listed = of(a, 'pays', 'below');
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('a state file an older arbiter kept, with no bond in its rows and no slash read off the chain', { timeout: 110000 }, async (t) => {
  const a = accused[1], s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  s.rewriteState((kept) => { delete kept.slashes; for (const v of Object.values(kept.handled)) delete v.bond; });
  s.listed = of(a, 'below', 'pays');
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('a slash the mempool dropped: the paying proof takes the bond as its own, and is paid from the first slash when a peer\'s miner took that one', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'above'), mineOnSend: false });
  await s.run();
  const theirs = s.chain.forget(); s.listed = of(a, 'pays', 'above');
  await s.run();
  assert.deepEqual(s.slashes(), [a.above, a.pays], s.out);
  s.chain.mine(1, { theirs });
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
});
