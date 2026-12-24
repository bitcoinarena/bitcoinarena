// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: after a lost state file, no single pass decides over the escrow of a slash that owes a player: a listing in between starts the day again, and the proof
// is read and paid when it is listed once more before the escrow is spent. The day counts only while the service looks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SLASH_HOLD_S } from '../src/arbiter.js';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

const DAY = 24 * 3600;
let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());
const sent = (method, _params, when) => method === 'sendrawtransaction' && when === 'after';
/** A slash that pays its own player, lost before its escrow was spent, its hold over, and one pass that found its proof listed by nobody: the day has begun. */
async function dayBegun(t, a) {
  const s = await stage(t, { listed: of(a, 'pays') });
  await s.run({ stop: sent });
  s.loseState(); s.listed = []; s.chain.mine(1, { afterS: SLASH_HOLD_S });
  await s.run();
  return s;
}
const heldNotTakenUp = (s, a, why) => assert.deepEqual([s.held().map((h) => h.slash), s.state().handled[a.pays], s.paid()], [[a.pays], undefined, NOTHING], `${why}:\n${s.out}`);

test('a slash that pays its own player, lost before its escrow was spent, its proof listed by nobody, by a seat for one pass, by nobody, and again', { timeout: 110000 }, async (t) => {
  const [a] = accused, mine = of(a, 'pays'), s = await stage(t, { listed: mine });
  const holds = (why) => assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.pays], NOTHING], `${why}:\n${s.out}`);
  await s.run({ stop: sent });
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

test('a service that was off for a week takes nothing up in its first pass: the day starts again, and the proof listed in the second pass is paid', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await dayBegun(t, a), [first] = s.held();
  s.chain.mine(1, { afterS: 7 * DAY });
  // its last look is a week old by its own clock
  s.rewriteState((kept) => { for (const seen of Object.values(kept.unlisted)) if (seen.atMs) seen.atMs -= 7 * DAY * 1000; });
  await s.run();
  heldNotTakenUp(s, a, 'nobody was asked in that week');
  assert.equal(Date.parse(s.held()[0].until), Date.parse(first.until) + 7 * DAY * 1000);
  assert.doesNotMatch(s.out, /"alert":"this state did not hold that slash/);
  s.listed = of(a, 'pays');
  await s.run();
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('a pass that cannot read the hold while a seat lists the proof starts the day again all the same', { timeout: 110000 }, async (t) => {
  const [a] = accused, s = await dayBegun(t, a), [first] = s.held(), [slash] = Object.keys(s.state().unlisted);
  s.listed = of(a, 'pays'); s.silent = 4; s.chain.mine(1, { afterS: DAY });
  await s.run({ unanswered: (method, params) => method === 'gettxout' && params[0] === slash && params[2] === false });
  assert.deepEqual([s.held().map((h) => h.slash), s.paid()], [[a.pays], NOTHING], s.out);
  s.listed = [];
  await s.run();
  heldNotTakenUp(s, a, 'the listing began the day again, a day after it first began');
  assert.equal(Date.parse(s.held()[0].until), Date.parse(first.until) + DAY * 1000);
});
