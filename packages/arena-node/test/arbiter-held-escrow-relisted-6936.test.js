// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, no length of time and no silence of the seats decides over the escrow of a slash that owes a player: it stays held while
// no seat lists the proof, and the proof is read and paid when it is listed at last.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

const DAY = 24 * 3600;
let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('a slash that pays its own player, lost before its escrow was spent, its proof listed by nobody: held after its hold, a week, a month and a chain that jumps, and paid once it is listed', { timeout: 110000 }, async (t) => {
  const [a] = accused, mine = of(a, 'pays'), s = await stage(t, { listed: mine });
  await s.run({ stop: (method, _params, when) => method === 'sendrawtransaction' && when === 'after' });
  s.loseState(); s.listed = [];
  // the last: a node that answered with an old tip and then caught up, so that many blocks and days pass between two passes
  for (const [why, blocks, afterS] of [['its hold is over', 1, SLASH_HOLD_S], ['a week later', 1, 7 * DAY], ['a month later', 1, 30 * DAY], ['150 blocks and 40 days at once', 150, 40 * DAY]]) {
    s.chain.mine(blocks, { afterS });
    await s.run();
    assert.deepEqual([s.held().map((h) => [h.slash, h.until]), s.state().handled[a.pays], s.paid()], [[[a.pays, null]], undefined, NOTHING], `${why}:\n${s.out}`);
    assert.match(s.held()[0].why, /stays held until that proof is listed and read to its end: without it the escrow is never paid out.*Start the seat that holds the proof/);
  }
  s.listed = mine;
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held()], [PAID, 1, []], s.out);
});
