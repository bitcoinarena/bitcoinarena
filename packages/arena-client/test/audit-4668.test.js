// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4668 (audit wf20 c1-page-attest-1): the page locks a market stake for whatever stake_expiry_blocks the round's contract names, with no upper
// bound. page-lock.js paysIntoALock checks the round with custodyFieldsAreValid(round, { manifest: { resultType: 2, marketTerms } })
// -> lock-expiry.js stakeExpiryFits, which asks only for AT LEAST marketExpiryBlocks; the lock is then made for exactly
// Number(round.stakeExpiryBlocks) blocks (page-lock.js `delta`). A round contract a seat lists (its id hashes it, so it is
// self-consistent) naming stake_expiry_blocks = 0xffffffff passes the page and the seats' door alike, and every lock of it that
// no seat forfeits (late/refused/unfilled lock, waiting forfeit) comes back only after ~4.29e9 blocks: never.
// SAFE: a market round naming a lock span far beyond what its own life needs is refused, as one naming too little is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stakeExpiryFits, marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const TERMS = { resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n };
// the manifest exactly as page-lock.js paysIntoALock hands it (round.marketTerms set by the page from its pinned market)
const PAGE_MANIFEST = { resultType: 2, marketTerms: TERMS };
const Q = 1791598500000n;
const round = (over = {}) => ({ networkId: NETWORK_ID_TESTNET4, committeeTimeMs: Q - 900000n, entryCloseMs: Q + 900000n, objectionWindowMs: 600000n, stakeExpiryBlocks: 80, ...over });

test('a market round naming a lock span ~4.29e9 blocks past its need is refused before the page locks a stake for it', () => {
  const need = marketExpiryBlocks(round(), TERMS);
  assert.equal(need.blocks, 80);   // 80 minutes of life at testnet4's fastest block
  assert.equal(stakeExpiryFits(round(), { manifest: PAGE_MANIFEST }).ok, true);
  const huge = stakeExpiryFits(round({ stakeExpiryBlocks: 0xffffffff }), { manifest: PAGE_MANIFEST });
  assert.equal(huge.ok, false, `a round whose locks expire after ${0xffffffff} blocks (need ${need.blocks}) is taken: ${JSON.stringify(huge)}`);
  const year = stakeExpiryFits(round({ stakeExpiryBlocks: 1_000_000 }), { manifest: PAGE_MANIFEST });
  assert.equal(year.ok, false, `a round whose locks expire after 1,000,000 blocks (~19 years at 10 min) for an 80-minute market is taken: ${JSON.stringify(year)}`);
});
