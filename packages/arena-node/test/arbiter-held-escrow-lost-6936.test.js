// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: the state file lost after an escrow was spent. No other bond pays its loss again, and what is told says whether the player was paid.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID, NOTHING } from './arbiter-held-escrow-fixture.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());
// the second signer's proof sorts before the first's: read in that order it would be paid the loss the first bond paid already
const second = () => of(accused[3], 'pays');

test('lost after the player was paid from the held escrow: that is told, with no alert', { timeout: 110000 }, async (t) => {
  const mine = of(accused[4], 'pays', 'below'), s = await stage(t, { listed: of(accused[4], 'below') });
  await s.run();
  s.listed = mine;
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
  s.loseState(); s.listed = [...mine, ...second()];
  await s.run();
  assert.match(s.out, /"paidBefore":1/);
  assert.doesNotMatch(s.out, /"alert"/);
  assert.deepEqual([s.paid(), s.slashes().length, s.held().map((h) => h.slash)], [PAID, 2, [accused[3].pays]], s.out);
});

test('lost after the player was paid and had collected it: the tool finds no such contract any more, and that is told with no alert', { timeout: 110000 }, async (t) => {
  const mine = of(accused[4], 'pays'), s = await stage(t, { listed: mine });
  await s.run();
  assert.deepEqual(s.paid(), PAID, s.out);
  s.collect(); s.loseState();
  await s.run();
  assert.match(s.out, /"payoutAccepted":true/);
  assert.doesNotMatch(s.out, /"alert"/);
  assert.deepEqual([s.paid(), s.slashes().length], [PAID, 1], s.out);
});

test('lost after the escrow was spent and before the player was paid: an alert says that the player may be unpaid', { timeout: 110000 }, async (t) => {
  const mine = of(accused[4], 'pays'), s = await stage(t, { listed: mine });
  await s.run({ stopTool: { mode: 'pay', when: 'before' } });
  s.loseState(); s.listed = [...mine, ...second()];
  await s.run();
  assert.match(s.out, /"alert":"its escrow is spent, and neither this state nor its client shows these players paid/);
  assert.match(s.out, /"client":\{"[0-9a-f]{64}":"it made no payout for that slash"\},"players":\[\{"key":"[0-9a-f]{64}","msat":"190000","federation":"[0-9a-f]{64}"\}\]/);
  assert.doesNotMatch(s.out, /"paidBefore"|"payoutAccepted"/);
  assert.deepEqual([s.paid(), s.slashes().length], [NOTHING, 2], s.out);
});

test('lost between the payouts of two federations: the alert names the players of the one whose client shows no payout, and nobody else', { timeout: 110000 }, async (t) => {
  const mine = of(accused[4], 'pays'), [[name]] = mine, other = 'ee'.repeat(32), s = await stage(t, { listed: mine });
  await s.run({ stopTool: { mode: 'pay', when: 'after' } });
  assert.deepEqual(s.paid(), PAID, s.out);
  s.loseState();
  await s.run();
  assert.match(s.out, /"paidBefore":1/);
  // the round has one federation: the row read again after the loss gets a second player, of a federation the client made no payout in
  s.rewriteState(({ handled: { [name]: v } }) => { delete v.settled; v.players.push({ ...v.players[0], federation: other }); });
  await s.run();
  const alerts = s.out.split('\n').filter((l) => l.includes('"alert":"its escrow is spent')).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  assert.deepEqual(alerts.map((x) => [x.client, x.players.map((p) => p.federation)]), [[{ [other]: 'it made no payout for that slash' }, [other]]], s.out);
  assert.deepEqual(s.paid(), PAID, s.out);
});
