// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, the escrow of a slash whose proof no seat lists any more stays held however long that lasts, and so does a paying proof of
// that bond. GET /status does not say that nothing is held when the chain was not read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

const DAY = 24 * 3600;
let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('no seat lists the first proof any more: its escrow and the paying proof of that bond wait however long, and the paying one is paid from it once the first is listed', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below') });
  await s.run();
  s.loseState(); s.listed = of(a, 'pays');
  for (const afterS of [SLASH_HOLD_S, 7 * DAY, 30 * DAY]) {
    s.chain.mine(1, { afterS });
    await s.run();
    assert.deepEqual([s.held().map((h) => [h.slash, h.until]), s.paid(), s.slashes().length], [[[a.below, null]], NOTHING, 1], s.out);
    assert.match(s.out, /That proof is read first: this one waits until a seat lists it/);
  }
  s.listed = of(a, 'pays', 'below');
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held()], [PAID, 1, []], s.out);
});

test('a service whose chain gives no answer does not say that no escrow is held', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: [] }), status = await s.statusWithoutChain();
  assert.equal(status.escrowsHeld, null);
  assert.match(status.escrowsHeldWhy, /not known yet/);
});
