// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3965: GET /owner/standing warns when the advertisement is stale (with the reason and the refresher's next time), when the node wallet
// is below the fee reserve (yellow) or below one update (red), and when the auto-update service is not running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advertStaleWarning, advertFundsWarning, updaterWarning } from '../src/game-standing.js';

const now = 50_000_000;
const games = [{ name: 'rock-paper-scissors', title: 'Rock Paper Scissors', hosted: true, eligible: false }, { name: 'nextblock', title: 'Next Block', hosted: true, eligible: true },
  { name: 'tictactoe', title: 'Tic Tac Toe', hosted: false, eligible: false }];

test('stale: the games it misses and the reason - unpaid, sent and pending, the last error, no refresh yet', () => {
  assert.equal(advertStaleWarning({ games, inCensus: false, nowMs: now }), null, 'not in a census: nothing to compare');
  assert.equal(advertStaleWarning({ games: games.slice(1), inCensus: true, nowMs: now }), null, 'every hosted game named');
  const e = advertStaleWarning({ games, inCensus: true, check: { running: true, nextMs: now + 7 * 60000, last: { atMs: now - 3 * 60000, ok: false, why: 'another update of this node is still running' } }, nowMs: now });
  assert.equal(e.urgent, true); assert.equal(e.level, 'bad'); assert.equal(e.action, 'advert-refresh'); assert.deepEqual(e.games, ['rock-paper-scissors']);
  assert.match(e.says, /^Your node's advertisement is stale: it does not name or declare Rock Paper Scissors, so their rounds leave this node out\. Reason: the last refresh \(3 min ago\) failed: another update of this node is still running\. Next refresh in 7 min\.$/);
  assert.match(advertStaleWarning({ games, inCensus: true, check: { running: true }, unpaid: { warning: {} }, nowMs: now }).reason, /cannot pay/);
  assert.match(advertStaleWarning({ games, inCensus: true, check: { running: true, last: { atMs: now, ok: true }, lastSent: { txid: 'cd', atMs: now - 20 * 60000 } }, nowMs: now }).reason, /update cd was sent 20 min ago; the census takes it about 6 blocks later/);
  assert.match(advertStaleWarning({ games, inCensus: true, check: null, nowMs: now }).reason, /not refreshing/);
  assert.match(advertStaleWarning({ games, inCensus: true, check: { running: true, last: null }, nowMs: now }).reason, /not refreshed its advertisement since it started/);
});

test('funds: yellow below the reserve, red below one update, nothing at ok or while the unpaid banner shows', () => {
  const f = { ok: true, haveSats: '5000', oneSats: '1272', reserveSats: '15000', sendSats: '10000', deposit: 'tb1qdep' };
  const low = advertFundsWarning({ ...f, level: 'low' });
  assert.equal(low.level, 'warn'); assert.equal(low.urgent, false);
  assert.equal(low.says, 'Your node wallet holds 5,000 sat, below the fee reserve of 15,000 sat (about 5 advertisement updates). Send 10,000 sat to tb1qdep so the next updates are paid.');
  const short = advertFundsWarning({ ...f, level: 'short', haveSats: '200', sendSats: '14800' });
  assert.equal(short.level, 'bad'); assert.equal(short.urgent, true);
  assert.match(short.says, /holds 200 sat, less than one advertisement update costs \(1,272 sat\): the next update .* fails\. Send 14,800 sat to tb1qdep\./);
  assert.equal(advertFundsWarning({ ...f, level: 'ok' }), null);
  assert.equal(advertFundsWarning({ ...f, level: 'short' }, { warning: {} }), null);
  assert.equal(advertFundsWarning({ ok: false, why: 'no bond' }), null);
});

test('the updater: a warning only when auto update is on and its service is not running', () => {
  assert.match(updaterWarning({ on: true, installed: true, running: false }).says, /^The auto-update service is not running: this node is not moved to new releases\. Its advertisement is still refreshed by the node itself/);
  assert.match(updaterWarning({ on: true, installed: false, running: false }).says, /not installed/);
  assert.equal(updaterWarning({ on: true, running: true }), null);
  assert.equal(updaterWarning({ on: false, running: null }), null);
  assert.equal(updaterWarning({ on: true, running: null }), null);
});
