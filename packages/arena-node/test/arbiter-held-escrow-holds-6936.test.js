// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: what may hold the escrow of a slash that paid nobody, how long, and what it never holds: a slash, or another bond.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING, LOSS, ALL_TO_RESERVES } from './arbiter-held-escrow-fixture.js';
import { b32 } from './window-fixture.js';
import { SLASH_HOLD_S, arbitrationMembers, serveArbiter } from '../src/arbiter.js';

let round, accused, stage, close;
before(async () => { ({ round, accused, stage, close } = await heldEscrow({ auditor: b32(0x5a) })); });
after(() => close());

test('a proof the accused made for a puppet player holds the reserves\' part 30 days, no slash and no other bond', { timeout: 110000 }, async (t) => {
  const [a, other] = accused, puppet = await round.puppetOf(a.secret);
  const s = await stage(t, { listed: [[puppet, a.node], ...of(a, 'below'), ...of(other, 'pays')] });
  await s.run();
  assert.deepEqual(s.slashes().sort(), [a.below, other.pays].sort(), s.out);
  assert.deepEqual(s.paid(), PAID, 'the other bond pays its player and the reserves meanwhile');
  assert.deepEqual(s.held().map((h) => [h.slash, h.waitsFor]), [[a.below, [puppet]]], s.out);
  s.chain.mine(1, { afterS: SLASH_HOLD_S - 1 });
  await s.run();
  assert.equal(s.held().length, 1, 'a second before the end it is held');
  s.chain.mine(1, { afterS: 1 });
  await s.run();
  assert.equal(s.held().length, 0, s.out);
  assert.deepEqual(s.paid(), { ...PAID, reserves: PAID.reserves + ALL_TO_RESERVES }, 'the whole escrow went to the reserves');
});

test('five false signers, each with a proof of its own that pays nobody: five bonds taken, the loss paid once over all of them', { timeout: 110000 }, async (t) => {
  const s = await stage(t, { listed: accused.flatMap((a, i) => of(a, 'pays', i % 2 ? 'above' : 'below')), silent: 4 });
  await s.run();
  assert.deepEqual([s.slashes().length, s.held().length, s.paid()], [5, 5, NOTHING], s.out);
  s.silent = 0;
  await s.run();
  assert.deepEqual([s.slashes().length, s.held().length], [5, 0], s.out);
  assert.deepEqual(s.paid(), { ...PAID, reserves: 5 * ALL_TO_RESERVES - LOSS }, s.out);
});

test('a proof against an auditor waits for the round before it can be judged, and holds the escrow of the auditor\'s other slash', { timeout: 110000 }, async (t) => {
  const audit = await round.auditOf(), s = await stage(t, { listed: of(audit, 'free'), mineOnSend: false });
  await s.run();
  assert.deepEqual(s.slashes(), [audit.free], s.out);
  s.chain.mine(); s.silent = 4;
  s.listed = of(audit, 'free', 'pays');
  await s.run();
  assert.deepEqual([s.held().map((h) => h.waitsFor), s.paid()], [[[audit.pays]], NOTHING], s.out);
  s.silent = 0;
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('a listed proof no seat hands out holds the escrow of the same node\'s other slash until it is read', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await stage(t, { listed: of(a, 'below', 'pays'), unserved: [a.pays] });
  await s.run();
  assert.deepEqual([s.slashes(), s.held().map((h) => h.waitsFor), s.paid()], [[a.below], [[a.pays]], NOTHING], s.out);
  s.unserved = [];
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('GET /status lists the escrows held', async () => {
  const held = [{ slash: 'ab'.repeat(32), sats: '998000', proofs: 1, waitsFor: ['cd'.repeat(32)], until: '2026-01-31T00:00:00.000Z' }];
  const doors = await serveArbiter({ set: arbitrationMembers('regtest'), allow: () => ({ ok: true }), escrowsHeld: () => held });
  try { assert.deepEqual((await (await fetch(`http://127.0.0.1:${doors.port}/status`)).json()).escrowsHeld, held); } finally { await doors.close(); }
});
