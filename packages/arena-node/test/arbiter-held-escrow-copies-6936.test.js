// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: an older copy of the state file put back, or the file lost with two signers' slashes on the chain: the loss is paid once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, RUNS_END_THEMSELVES, PAID } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());
const mine = () => of(accused[4], 'pays', 'below'), second = () => of(accused[3], 'pays');

test('an old copy, from while the escrow was held, put back after the player was paid', RUNS_END_THEMSELVES, async (t) => {
  const s = await stage(t, { listed: of(accused[4], 'below') });
  await s.run();
  s.keepCopy(); s.listed = mine();
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
  s.putBackCopy(); s.listed = [...mine(), ...second()];
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 2], s.out);
});

test('lost after the player was paid and another signer\'s slash was mined, its escrow unspent: that escrow is held', RUNS_END_THEMSELVES, async (t) => {
  const s = await stage(t, { listed: mine() });
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
  s.listed = [...mine(), ...second()];
  await s.run({ stop: (method, _params, when) => method === 'sendrawtransaction' && when === 'after' });
  s.loseState();
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length, s.held().map((h) => h.slash)], [PAID, 2, [accused[3].pays]], s.out);
});
