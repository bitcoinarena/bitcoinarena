// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, no single pass decides over the escrow of a slash that owes a player: a listing in between starts the day again, and the proof
// is read and paid when it is listed once more before the escrow is spent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

const DAY = 24 * 3600;
let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('a slash that pays its own player, lost before its escrow was spent, its proof listed by nobody, by a seat for one pass, by nobody, and again', { timeout: 110000 }, async (t) => {
  const [a] = accused, mine = of(a, 'pays'), s = await stage(t, { listed: mine });
  const holds = (why) => assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.pays], NOTHING], `${why}:\n${s.out}`);
  await s.run({ stop: (method, _params, when) => method === 'sendrawtransaction' && when === 'after' });
  s.loseState(); s.listed = []; s.chain.mine(1, { afterS: SLASH_HOLD_S });
  await s.run();
  holds('the hold is over at the first pass, and one pass does not decide');
  s.listed = mine; s.silent = 4; s.chain.mine(1, { afterS: DAY });
  await s.run();
  holds('it is listed, and too few seats answer about the round');
  assert.equal(s.held()[0].until, null);
  s.listed = [];
  await s.run();
  holds('the day begins again');
  s.chain.mine(1, { afterS: DAY });
  await s.run();
  assert.deepEqual([s.state().handled[a.pays].unlisted, s.paid()], [true, NOTHING], s.out);
  s.listed = mine; s.silent = 0;
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});
