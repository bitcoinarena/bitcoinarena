// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a paying slash the mempool refuses holds back no other of its round, and one sent with no answer is counted before another pays the same
// loss, also before one that was given up and that a peer had mined.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, RUNS_END_THEMSELVES, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

test('a paying slash the mempool refuses: another signer\'s slash of the round pays the loss in the same pass, and the refused one follows', RUNS_END_THEMSELVES, async (t) => {
  const [first, other] = accused, s = await stage(t, { listed: [...of(first, 'pays'), ...of(other, 'pays')], refused: first.pays });
  await s.run();
  assert.deepEqual([s.slashes(), s.paid()], [[other.pays], PAID], s.out);
  s.refused = null;
  await s.run();
  assert.deepEqual([s.slashes(), s.paid(), s.held().map((h) => h.slash)], [[other.pays, first.pays], PAID, [first.pays]], s.out);
});

test('a paying slash sent, no answer: the proof of another signer read ahead of it does not pay the loss again', RUNS_END_THEMSELVES, async (t) => {
  const s = await stage(t, { listed: of(accused[4], 'pays') });
  await s.run({ stop: (method, _params, when) => method === 'sendrawtransaction' && when === 'after' });
  s.listed = [...of(accused[3], 'pays'), ...s.listed];
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 2], s.out);
});

test('two answers lost, and the slash that was given up is mined by a peer while the other is not answered: the loss is paid once', RUNS_END_THEMSELVES, async (t) => {
  const [other, first] = accused, sent = (method, _params, when) => method === 'sendrawtransaction' && when === 'after';
  const s = await stage(t, { listed: of(first, 'pays'), mineOnSend: false });
  await s.run({ stop: sent });
  const theirs = s.chain.forget(); s.refused = first.pays; s.listed = [...of(other, 'pays'), ...of(first, 'pays')];
  await s.run({ unanswered: (...call) => { if (!sent(...call)) return false; s.chain.mine(1, { theirs }); return true; } });
  assert.deepEqual([s.slashes(), s.paid()], [[first.pays, other.pays], NOTHING], s.out);
  await s.run();
  assert.deepEqual([s.slashes().length, s.paid(), s.held().map((h) => h.slash)], [2, PAID, [first.pays]], s.out);
});
