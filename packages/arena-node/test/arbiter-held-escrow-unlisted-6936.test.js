// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, a slash whose proof no seat lists any more holds its escrow for the 30 days and a day more, and no longer, and GET /status does
// not say that nothing is held when the chain was not read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

const DAY = 24 * 3600;
let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('no seat lists the first proof any more: the paying one waits to the end of the hold and a day more, and is then paid from that escrow', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below') });
  const holds = (why) => assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.below], NOTHING], `${why}:\n${s.out}`);
  await s.run();
  const [first] = s.held();
  s.loseState(); s.listed = of(a, 'pays'); s.chain.mine(1, { afterS: SLASH_HOLD_S }); s.deaf = 4;
  await s.run();
  holds('four of the seven seats give no listing, so nobody knows that none has it');
  assert.equal(Date.parse(s.held()[0].until), Date.parse(first.until) + DAY * 1000);
  assert.match(s.held()[0].why, /the players this slash owes are not paid.*Start the seat that holds the proof/);
  s.deaf = 0; s.chain.mine(1, { afterS: DAY });
  await s.run();
  holds('the day begins with the first pass that hears enough seats');
  s.chain.mine(1, { afterS: DAY });
  await s.run();
  assert.match(s.out, /in a whole day of passes after its hold no seat that answered listed its proof.*are then not paid\. Start the seat that holds the proof now/);
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held()], [PAID, 1, []], s.out);
  assert.ok(s.state().events[`slash:${a.below}`], 'its slash event is published');
});

test('a service whose chain gives no answer does not say that no escrow is held', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: [] }), status = await s.statusWithoutChain();
  assert.equal(status.escrowsHeld, null);
  assert.match(status.escrowsHeldWhy, /not known yet/);
});
