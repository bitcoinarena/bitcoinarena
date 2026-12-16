// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 page-client 1: the leaderboard payout form takes the chain tip (and the list) from ONE seat.
// fetchLeaderboards answers the list of "the node that answers with the most" and that node's `tip`. The proposals page
// (src/arena-ui/proposals/forum.js payoutView) then signs the player's leaderboard payout request with publishedHeight = that tip
// and paymentHeight = heightAtDate({ tip }). One seat of seven that lists one invented request more than the honest seats sets the
// tip the player signs: a tip far below the chain's makes the signed request's 2-week vote end before it is published (the node
// checks only "publishedHeight not above tip + 1", funding-book.js), and the list shown is that one seat's (an invented "passed").
// Safe: the tip is what most seats say (as fetchProposals takes the median), and a request is listed only when several seats hold it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLeaderboards } from '../src/leaderboard-page.js';

const HONEST_TIP = 130000;
const real = { id: 'aa'.repeat(32), top: 10, amountSats: '50000', scope: 0, periodDays: 7, paymentHeight: HONEST_TIP + 2000, federation: 'bb'.repeat(32), splitBps: [], vote: { state: 'voting' } };
const fake = { id: 'cc'.repeat(32), top: 3, amountSats: '900000', scope: 0, periodDays: 7, paymentHeight: 1, federation: 'bb'.repeat(32), splitBps: [], vote: { state: 'passed', count: { yesOfAllPct: 99 } } };

test('one seat of seven does not set the tip the leaderboard payout is signed at, nor the list shown', async () => {
  const nodes = ['https://s1.example', 'https://s2.example', 'https://s3.example', 'https://s4.example', 'https://s5.example', 'https://s6.example', 'https://evil.example'];
  const fetcher = async (url) => {
    const evil = url.startsWith('https://evil.example');
    const body = evil ? { tip: 1000, leaderboards: [real, fake], proposals: [] } : { tip: HONEST_TIP, leaderboards: [real], proposals: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const got = await fetchLeaderboards({ nodes, fetcher });
  assert.equal(got.ok, true);
  assert.equal(Number(got.tip), HONEST_TIP, `the tip a player's payout request is signed at is the one seat's ${got.tip}, not the ${HONEST_TIP} six seats say`);
  assert.ok(!got.leaderboards.some((p) => p.id === fake.id), 'a request only the one seat lists (shown as passed, YES 99 %) is listed to the player');
});
