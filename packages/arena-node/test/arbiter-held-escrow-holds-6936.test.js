// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: a held escrow holds back no slash and no other bond, pays a loss once however many bonds are held, and is told in GET /status.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';
import { b32 } from './window-fixture.js';
import { arbitrationMembers, serveArbiter } from '../src/arbiter.js';

let round, accused, stage, close;
before(async () => { ({ round, accused, stage, close } = await heldEscrow({ auditor: b32(0x5a) })); });
after(() => close());

test('a proof the accused made for a puppet player waits, and no slash and no other bond waits with it', { timeout: 110000 }, async (t) => {
  const [a, other] = accused, puppet = await round.puppetOf(a.secret);
  const s = await stage(t, { listed: [[puppet, a.node], ...of(a, 'below'), ...of(other, 'pays')] });
  await s.run();
  assert.deepEqual(s.slashes().sort(), [a.below, other.pays].sort(), s.out);
  assert.deepEqual([s.paid(), s.held().map((h) => h.slash)], [PAID, [a.below]], s.out);
});

test('five false signers, each with a proof of its own that pays nobody: five bonds taken, the loss paid once over all of them', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: accused.flatMap((a, i) => of(a, i % 2 ? 'above' : 'below')) });
  await s.run();
  assert.deepEqual([s.slashes().length, s.held().length, s.paid()], [5, 5, NOTHING], s.out);
  s.listed = [...s.listed, ...accused.flatMap((a) => of(a, 'pays'))];
  await s.run();
  assert.deepEqual([s.slashes().length, s.held().length, s.paid()], [5, 4, PAID], s.out);
});

test('a proof against an auditor pays from the escrow of the auditor\'s other slash', { timeout: 110000 }, async (t) => {
  const audit = await round.auditOf(), s = await stage(t, { listed: of(audit, 'free') });
  await s.run();
  assert.deepEqual([s.slashes(), s.paid()], [[audit.free], NOTHING], s.out);
  s.listed = of(audit, 'free', 'pays');
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('GET /status lists the escrows held, and says that it does not know them before the first pass is over', async () => {
  let held = null;
  const doors = await serveArbiter({ set: arbitrationMembers('regtest'), allow: () => ({ ok: true }), escrowsHeld: () => held });
  const status = async () => (await fetch(`http://127.0.0.1:${doors.port}/status`)).json();
  try {
    const before = await status();
    assert.equal(before.escrowsHeld, null);
    assert.match(before.escrowsHeldWhy, /not known yet/);
    held = [{ slash: 'ab'.repeat(32), sats: '998000', until: '2026-01-31T00:00:00.000Z' }];
    const now = await status();
    assert.deepEqual([now.escrowsHeld, now.escrowsHeldWhy], [held, undefined]);
  } finally { await doors.close(); }
});
