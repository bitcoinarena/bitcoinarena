// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 page-client 2: fetchFees counts seats only on the FEE SET, then answers the tip, schedule, limits, sums and the
// proposal list of the first agreeing seat (`a = best[0]`) as they are. One seat of seven, listed first, that echoes the honest
// fee set beside its own tip / schedule sets what the fee-proposal form (src/arena-ui/proposals/forum.js feesView) checks the
// player's proposal against and signs as its publishedHeight (Number(r.tip)) - the six honest seats are not consulted for it.
// Safe: the values the form signs or checks against are what the agreeing seats agree on (as fetchProposals takes the median tip),
// never one seat's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFees } from '../src/fee-proposal-page.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';

const HONEST_TIP = 130000;
const SCHEDULE = { signal: 2016, vote: 2016, decideDepth: 6 };

test('one seat of seven, listed first, does not set the tip and schedule the fee proposal form signs and checks', async () => {
  const nodes = ['https://evil.example', 'https://s1.example', 'https://s2.example', 'https://s3.example', 'https://s4.example', 'https://s5.example', 'https://s6.example'];
  const inForce = { ...FEES_TODAY };
  const fetcher = async (url) => {
    const evil = url.startsWith('https://evil.example');
    const body = evil
      ? { inForce, tip: 1000, schedule: { signal: 0, vote: 1, decideDepth: 0 }, limits: {}, sums: {}, proposals: [{ id: 'ff'.repeat(32), state: 'passed' }] }
      : { inForce, tip: HONEST_TIP, schedule: SCHEDULE, limits: {}, sums: {}, proposals: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  // keys: [] and no verify: every host is one seat (seatsOf), as on a page whose seats sit on distinct hosts
  const got = await fetchFees({ nodes, fetcher, keys: [], verify: null, timeoutMs: 2000 });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.agreeing, 7);
  assert.equal(Number(got.tip), HONEST_TIP, `the publishedHeight the form signs is the one seat's tip ${got.tip}, not the ${HONEST_TIP} six seats say`);
  assert.deepEqual(got.schedule, SCHEDULE, 'the schedule the proposal is checked against is the one seat\'s');
});
