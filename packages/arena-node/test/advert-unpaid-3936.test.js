// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3936: an advertisement update the node wallet cannot pay is a red warning on the owner page (GET /owner/standing advertUnpaid):
// the share of the rounds missed, the amount and the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unpaidWarning } from '../src/game-standing.js';

const deposit = 'tb1pf8xjk4hssqpyrc87v78vnfhl6xc04k58sxn929xyecan5fjy3m0qxsm3qh';
const games = [{ name: 'rock-paper-scissors', hosted: true, eligible: false, share: 0.87 }, { name: 'nextblock', hosted: true, eligible: true, share: 0.08 },
  { name: 'updown', hosted: true, eligible: null, share: 0.03 }, { name: 'tictactoe', hosted: false, eligible: false, share: 0.02 }];

test('unpaid: urgent, the share of the rounds this node is left out of, the amount and the address', () => {
  const r = unpaidWarning({ kind: 'games', deposit, haveSats: '0', needSats: '1180', sendSats: '1180', suggestSats: '10000', sinceMs: 5 }, games);
  assert.equal(Math.round(r.missedShare * 100), 90, 'RPS and Up/Down: served here, not drawn');
  assert.equal(r.warning.urgent, true); assert.equal(r.warning.kind, 'advertisement update unpaid');
  assert.equal(r.warning.deposit, deposit); assert.equal(r.warning.sendSats, '10000');
  assert.match(r.warning.says, new RegExp(`^Your node is not eligible for 90 % of the rounds until you send 10,000 sat to ${deposit}: its wallet holds 0 sat and cannot pay the advertisement update that names its new games and protocols \\(1,180 sat\\)\\. The node tries again every 5 minutes`));
});

test('nothing unpaid: no warning; the share unknown: said so', () => {
  assert.equal(unpaidWarning(null, games), null);
  assert.equal(unpaidWarning(undefined, games), null);
  const r = unpaidWarning({ kind: 'games', deposit, haveSats: '0', sendSats: '1200' }, []);
  assert.equal(r.missedShare, null);
  assert.match(r.warning.says, /not eligible for an unknown share of the rounds until you send 1,200 sat/);
});
