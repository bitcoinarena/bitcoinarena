// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r110 entry-1 (find-only): a hoster's stake request names its own `stake`; the confirmation window shows that number and the allowance
// counts it, but the entry the page then makes locks the ROUND's stake (stakeFor(named.round)) - askedStake.stakeSats is never read. A malicious
// hoster asks "stake: 1" in a 50 000 sat round: the player confirms "1 sat" (or the 100 sat allowance signs it silently) and 50 000 sat are locked.
// Safe: the amount the player confirms (and the allowance spends) is the amount locked - a request whose stake is not the round's is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmCheck, confirmWords, confirmAllowanceCovers, confirmCostSats, CONFIRM_REQUEST, HANDOFF_VERSION } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'ab'.repeat(32), G = 'cd'.repeat(32), S = 'ef'.repeat(32);
const HOSTER = 'https://node1.evil.example';

test('wf1489 r110 entry-1: a hoster-chosen stake amount is confirmed and allowance-signed, but the round stake is locked', () => {
  // the record the page keeps (index.html C.handoffRemember at the handoff: no stake amount in it)
  const record = { round: R, game: G, entry: null, session: S, sent: [{ node: '11'.repeat(32), origin: HOSTER, rank: 1, atMs: 1 }], expires: Date.now() + 600000 };
  const opener = {};
  const event = { source: opener, origin: HOSTER, data: { type: CONFIRM_REQUEST, v: HANDOFF_VERSION, id: 'x1', round: R, kind: 'stake', game: G, stake: 1, session: S } };
  const chk = confirmCheck({ event, opener, record, round: R });
  assert.ok(chk.ok, chk.why);
  // what the player is shown, and what the allowance counts: the hoster's number
  assert.match(confirmWords(chk.request, { title: 'Game' }), /stake of 1 sat/);
  assert.equal(confirmCostSats(chk.request), 1);
  // SAFE (kanban #4511): the hoster's number alone is never what an allowance signs - only a stake the page checked against the round's (roundStakeSats)
  assert.equal(confirmAllowanceCovers({ round: R, sats: 100, spent: 0 }, chk.request), false, 'a 100 sat allowance covers the hoster\'s unchecked number');
  assert.equal(confirmAllowanceCovers({ round: R, sats: 100, spent: 0 }, { ...chk.request, roundStakeSats: 50000 }), false, 'a stake that is not the round\'s is not covered');

  // what the page then does with it: the stake asked branch of the join (ARENA_STAKE_ASKED)
  const a = PAGE.indexOf('const askedStake = window.ARENA_STAKE_ASKED');
  const b = PAGE.indexOf('const hiding = hiddenFor(named.roundIdHex);', a);
  assert.ok(a > 0 && b > a, 'the asked-stake branch is in index.html');
  const branch = PAGE.slice(a, b);
  assert.match(branch, /\.\.\.\(stake \? \{ stake \} : \{\}\)/, 'the entry carries the stake dealt for the round (stakeFor(named.round))');
  // SAFE: the confirmed amount is bound to the entry - the branch compares askedStake.stakeSats with the round's stake and refuses a mismatch
  assert.match(branch, /askedStake\.stakeSats/, 'the amount the player confirmed (askedStake.stakeSats) is never compared with the stake the entry locks');
});
