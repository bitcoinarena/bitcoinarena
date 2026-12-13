// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET ROUND'S LOCKS OUTLIVE ITS WHOLE LIFE (2026-10-09: "drop the fixed 144 blocks. Size expiry from
// the round end plus the void deadline plus the objection window plus a margin. Seats check that size; the page computes it").
//
// A lock expires back to its player at a block height, and nobody can claim it after: a lock that expires before its round
// is settled hands a loser its stake back. The fixed 144 blocks (§23.1) were a day on testnet4 and 24 minutes on the demo's
// 10 s regtest chain - shorter than one Up/Down window, its void deadline and its objection window together. So a market
// round names its own `stake_expiry_blocks`: enough blocks, at the FASTEST its chain can make them, to cover everything from
// its committee time (the earliest an entry can lock) to the latest it can be settled - window end, resolution delay, void
// deadline, objection window - and a margin. The page locks for exactly the round's number (page-lock.js, as before); every
// seat checks the round's number at its door and every lock against it. A game round keeps the ruled 144.
import { STAKE_EXPIRY_BLOCKS } from './constants.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from './genesis-ids.js';
import { OBJECTION_WINDOW_MS } from './constants.js';

const lxHex = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * THE FASTEST A CHAIN MAKES BLOCKS, per network: the demo's regtest chain is mined every 10 s; testnet4's are 10 min on
 * average but come in bursts at minimum difficulty (its 20-minute rule) - taken as one a minute, so a span sized by it
 * outlasts the time it was sized for. A network not named here has no market rounds.
 */
export const FASTEST_BLOCK_MS = Object.freeze({ [lxHex(NETWORK_ID_REGTEST)]: 10000n, [lxHex(NETWORK_ID_TESTNET4)]: 60000n });
export const LOCK_EXPIRY_MARGIN_MS = 30n * 60n * 1000n;
/** A grid series is posted for a day of rounds at most: the last round's entry close is within this of the committee time. */
export const SERIES_DAY_MS = 24n * 3600n * 1000n;

export const fastestBlockMsOf = (networkId) => FASTEST_BLOCK_MS[lxHex(networkId)] ?? null;

/** The latest a market round can be settled: its entry close, its resolution delay, its void deadline, its objection window. */
export function marketSettledByMs(contract, terms) {
  const objection = typeof contract.objectionWindowMs === 'bigint' ? contract.objectionWindowMs : OBJECTION_WINDOW_MS;
  return contract.entryCloseMs + terms.resolveAfterCloseMs + terms.deadlineAfterResolveMs + objection;
}

/** The blocks a market round's locks must last: from its committee time to its settled-by time and the margin. */
export function marketExpiryBlocks(contract, terms) {
  const blockMs = fastestBlockMsOf(contract.networkId);
  if (!blockMs) return { ok: false, why: 'that round\'s network names no fastest block time: it holds no market round' };
  const spanMs = marketSettledByMs(contract, terms) - contract.committeeTimeMs + LOCK_EXPIRY_MARGIN_MS;
  if (spanMs <= 0n) return { ok: false, why: 'that round is settled before its committee time' };
  return { ok: true, blocks: Number((spanMs + blockMs - 1n) / blockMs), spanMs, blockMs };
}

/**
 * DOES THE ROUND NAME THE RIGHT LOCK SPAN? A market with terms (an attested manifest naming `marketTerms`): at least
 * `marketExpiryBlocks` and at most twice that or 144 past it (kanban #4668); any other round: the ruled 144. `manifest` is the round's game's, as the seat hosts it or the page
 * pinned it; none - the ruled 144.
 */
export function stakeExpiryFits(contract, { manifest = null } = {}) {
  const terms = manifest && manifest.resultType === 2 && manifest.marketTerms ? manifest.marketTerms : null;
  if (!terms) {
    if (contract.stakeExpiryBlocks !== STAKE_EXPIRY_BLOCKS)
      return { ok: false, why: `that round names stake_expiry_blocks ${contract.stakeExpiryBlocks} where §23.1 rules ${STAKE_EXPIRY_BLOCKS}` };
    return { ok: true, blocks: STAKE_EXPIRY_BLOCKS };
  }
  const need = marketExpiryBlocks(contract, terms);
  if (!need.ok) return need;
  if (!Number.isInteger(contract.stakeExpiryBlocks) || contract.stakeExpiryBlocks < need.blocks)
    return { ok: false, why: `that market round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks must last ${need.blocks} blocks `
      + `(committee time to window end + void deadline + objection window + 30 min, at ${need.blockMs} ms a block)` };
  // ...AND AT MOST TWICE THAT, OR 144 PAST IT (kanban #4668): the page locks for exactly the round's number and every lock
  // no seat settles or forfeits comes back only at expiry, so a round naming 0xffffffff blocks froze its players' sats for
  // good. Creators name exactly `marketExpiryBlocks` (duty-day.js); the slack only absorbs a differing objection-window or
  // clock reading. Page and seats both refuse more, before any lock.
  // A ROUND OF A DAY'S GRID SERIES (kanban #4888, the owner's Up/Down entry refused 2026-12-13: round 17 of the day named 1241 blocks, its own
  // life needs 446, at most 892 were taken): every round of a grid names the span of the grid's LAST round (grid-build.js - one template, one
  // number), so an early round names far more than its own life. For a round of a series the bound is a whole day of rounds past its committee
  // time - still a bound (a day and its deadlines), never the 0xffffffff of #4668.
  let most = Math.max(need.blocks * 2, need.blocks + STAKE_EXPIRY_BLOCKS);
  if (contract.seriesId) {
    const day = marketExpiryBlocks({ ...contract, entryCloseMs: contract.committeeTimeMs + SERIES_DAY_MS }, terms);
    if (day.ok) most = Math.max(most, day.blocks);
  }
  if (contract.stakeExpiryBlocks > most)
    return { ok: false, why: `that market round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks need only ${need.blocks} blocks `
      + `(at most ${most} are taken: a longer lock freezes a player's stake past the round's whole life)` };
  return { ok: true, blocks: contract.stakeExpiryBlocks, need: need.blocks };
}
