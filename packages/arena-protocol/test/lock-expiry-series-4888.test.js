// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND OF A DAY'S GRID SERIES NAMES ITS GRID'S LOCK SPAN (kanban #4888, the owner 2026-12-13: Up/Down v28 round f46b1cc1 - round 17 of the
// day, committee 03:54:57Z, entry close 10:30Z - named 1241 blocks; its own life needs 446, and the #4668 cap took at most 892, so every
// early round of the day refused every entry). grid-build.js sizes the whole grid by its last round; a series round may name up to a day of
// rounds past its committee time - and no more (the #4668 freeze stays refused).
import test from 'node:test';
import assert from 'node:assert/strict';
import { stakeExpiryFits, marketExpiryBlocks, SERIES_DAY_MS } from '../src/lock-expiry.js';
import { NETWORK_ID_TESTNET4 } from '../src/genesis-ids.js';

const MARKET = { resultType: 2, gameName: 'btc-updown-15m', roundPeriodMs: 900000n, marketTerms: { resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n } };
const committee = BigInt(Date.parse('2026-12-13T03:54:57.500Z'));
const close = BigInt(Date.parse('2026-12-13T10:30:00.000Z'));
const round = (over = {}) => ({ networkId: NETWORK_ID_TESTNET4, committeeTimeMs: committee, entryCloseMs: close, objectionWindowMs: 600000n, stakeExpiryBlocks: 1241, ...over });

test('#4888 the owner\'s Up/Down round: its own life needs 446 blocks, the grid named 1241 - taken for a round of a series', () => {
  assert.equal(marketExpiryBlocks(round(), MARKET.marketTerms).blocks, 446);
  const solo = stakeExpiryFits(round(), { manifest: MARKET });
  assert.equal(solo.ok, false, 'a round of no series keeps the #4668 cap');
  assert.match(solo.why, /at most 892/);
  const r = stakeExpiryFits(round({ seriesId: new Uint8Array(32).fill(7) }), { manifest: MARKET });
  assert.equal(r.ok, true, r.why);
});

// kanban #5866: the bound is a day past the round's own entry close (a series lasts at most a day), no longer a day past its committee time -
// a grid posted a day ahead names more than that (lock-expiry-series-5866.test.js)
test('#4888 a series round is still bounded: a day of rounds past its own close, never a frozen stake', () => {
  const day = marketExpiryBlocks(round({ entryCloseMs: close + SERIES_DAY_MS }), MARKET.marketTerms).blocks;
  const s = new Uint8Array(32).fill(7);
  assert.equal(stakeExpiryFits(round({ seriesId: s, stakeExpiryBlocks: day }), { manifest: MARKET }).ok, true);
  assert.equal(stakeExpiryFits(round({ seriesId: s, stakeExpiryBlocks: day + 1 }), { manifest: MARKET }).ok, false);
  assert.equal(stakeExpiryFits(round({ seriesId: s, stakeExpiryBlocks: 0xffffffff }), { manifest: MARKET }).ok, false);
});
