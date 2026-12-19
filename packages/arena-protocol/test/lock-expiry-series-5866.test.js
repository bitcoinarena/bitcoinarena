// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DAY GRID POSTED A DAY AHEAD NAMES A LOCK SPAN PAST "A DAY FROM ITS COMMITTEE TIME" (kanban #5866, the daily play test red since 2026-12-18):
// Up/Down round 592c9f2a - round 19 of its grid, committee 2026-12-18T15:00Z, entry close 2026-12-19T04:45Z - named 2015 blocks (the span of
// the grid's last round, 23:45Z that day). Its own life needs 875 blocks and the #4888 bound (a day past the committee time) took at most 1750,
// so every round of the grid closing before ~07:00Z refused every entry, on the page and at the seats' door. A series lasts at most a day
// (SERIES_MAX_MS), so its last round closes within a day of ANY of its rounds: that is the bound - still a bound, never the #4668 freeze.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stakeExpiryFits, marketExpiryBlocks } from '../src/lock-expiry.js';
import { NETWORK_ID_TESTNET4 } from '../src/genesis-ids.js';

const MARKET = { resultType: 2, gameName: 'btc-updown-15m', roundPeriodMs: 900000n, marketTerms: { resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n } };
const committee = BigInt(Date.parse('2026-12-18T15:00:00.000Z'));
const close = BigInt(Date.parse('2026-12-19T04:45:00.000Z'));
const series = new Uint8Array(32).fill(7);
const round = (over = {}) => ({ networkId: NETWORK_ID_TESTNET4, committeeTimeMs: committee, entryCloseMs: close, objectionWindowMs: 600000n,
  stakeExpiryBlocks: 2015, seriesId: series, roundIndex: 19, ...over });

test('#5866 the play test\'s Up/Down round: its own life needs 875 blocks, the grid named 2015 - taken for a round of a series', () => {
  assert.equal(marketExpiryBlocks(round(), MARKET.marketTerms).blocks, 875);
  const r = stakeExpiryFits(round(), { manifest: MARKET });
  assert.equal(r.ok, true, r.why);
  // the grid's last round (23:45Z) names the same 2015 and needs it all
  const last = round({ entryCloseMs: BigInt(Date.parse('2026-12-19T23:45:00.000Z')), roundIndex: 99 });
  assert.equal(marketExpiryBlocks(last, MARKET.marketTerms).blocks, 2015);
  assert.equal(stakeExpiryFits(last, { manifest: MARKET }).ok, true);
});

test('#5866 still bounded: no more than a day of rounds past this round\'s own close, never a frozen stake', () => {
  const most = marketExpiryBlocks(round({ entryCloseMs: close + 86400000n }), MARKET.marketTerms).blocks;
  assert.equal(stakeExpiryFits(round({ stakeExpiryBlocks: most }), { manifest: MARKET }).ok, true);
  const over = stakeExpiryFits(round({ stakeExpiryBlocks: most + 1 }), { manifest: MARKET });
  assert.equal(over.ok, false);
  assert.match(over.why, new RegExp(`at most ${most} are taken`));
  assert.equal(stakeExpiryFits(round({ stakeExpiryBlocks: 0xffffffff }), { manifest: MARKET }).ok, false);
  // a round of no series keeps the #4668 cap
  assert.equal(stakeExpiryFits(round({ seriesId: undefined, roundIndex: undefined }), { manifest: MARKET }).ok, false);
});
