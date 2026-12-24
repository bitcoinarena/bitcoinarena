// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, a slash whose proof no seat lists any more holds its escrow to the end of the 30 days and no longer, and GET /status does not
// say that nothing is held when the chain was not read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('no seat lists the first proof any more: the paying one waits to the end of the hold, and is then paid from that escrow', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  s.loseState(); s.listed = of(a, 'pays'); s.chain.mine(1, { afterS: SLASH_HOLD_S - 1 });
  await s.run();
  assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.below], NOTHING], s.out);
  s.chain.mine(1, { afterS: 1 }); s.deaf = 4;
  await s.run();
  assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.below], NOTHING], `four of the seven seats give no listing, so nobody knows that none has it:\n${s.out}`);
  s.deaf = 0;
  await s.run();
  assert.match(s.out, /no seat lists its proof and its hold is over/);
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held()], [PAID, 1, []], s.out);
});

test('a service whose chain gives no answer does not say that no escrow is held', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: [] }), status = await s.statusWithoutChain();
  assert.equal(status.escrowsHeld, null);
  assert.match(status.escrowsHeldWhy, /not known yet/);
});
