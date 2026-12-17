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
import { STAKE_EXPIRY_BLOCKS, runsPaidDay } from './constants.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from './genesis-ids.js';
import { OBJECTION_WINDOW_MS } from './constants.js';
import { toHex } from './bytes.js';
import { manifestFastestBlockMs } from './network-manifest.js';

const lxHex = (b) => (b ? toHex(b) : '');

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

/** A day's 86,400 s (day-round.js DAY_ROUND_MS; not imported, so the contract check stays free of the day round's file). */
const DAY_MS = 86400000n;
/**
 * A PAID DAY ROUND'S LOCK SPAN FROM ITS CENSUS HEIGHT (kanban #5125; ruling on #5202 point 1): 2 x (a day / the network's FASTEST BLOCK
 * INTERVAL) + 144 - mainnet (5 min) 720, testnet4 (1 min) 3,024, regtest (10 s) 17,424 blocks. The interval is the SIGNED NETWORK MANIFEST's
 * (network-manifest.js), never a constant here nor a setting: a network without a held, verified manifest has none, and the answer is null
 * (no paid day round can be made or taken there).
 */
export function dayExpiryBlocks(networkId) {
  const blockMs = manifestFastestBlockMs(networkId);
  if (blockMs === null || blockMs <= 0n) return null;
  return Number(2n * ((DAY_MS + blockMs - 1n) / blockMs)) + STAKE_EXPIRY_BLOCKS;
}
/**
 * THE ABSOLUTE EXPIRY HEIGHT OF A PAID DAY ROUND'S LOCKS (ruling on #5202 point 1): the posting's census height + its stake_expiry_blocks, both
 * in the signed round contract - one number for the round, the same at the page and every seat. Every lock of the round carries exactly it.
 */
export function dayLockExpiryHeight(contract) {
  if (!contract || !Number.isInteger(contract.censusHeight) || !Number.isInteger(contract.stakeExpiryBlocks)) return null;
  return contract.censusHeight + contract.stakeExpiryBlocks;
}
/**
 * THE FEWEST BLOCKS A PAID DAY ROUND'S LOCK MUST STILL HAVE WHEN IT IS TAKEN (the settlement's margin, ruling 14997 rule 6): the ruled 144. A lock
 * taken closer to the round's expiry height is refused by name; the committee refunds an entry whose lock nears it before the settlement.
 */
export const DAY_LOCK_MIN_LEFT = STAKE_EXPIRY_BLOCKS;
/** Does the manifest's day template stake (a paid day round's game, kanban #5125)? Read off the duty template alone (manifest-info.js DUTY_KIND.DAY = 4). */
const paidDayShape = (manifest) => !!manifest && Array.isArray(manifest.duty)
  && manifest.duty.some((s) => s && Number(s.kind) === 4 && Array.isArray(s.stakesSat) && s.stakesSat.length === 1 && BigInt(s.stakesSat[0]) > 0n);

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
  // A PAID DAY ROUND (kanban #5125 rule 6): exactly dayExpiryBlocks - its locks outlive the day and its settlement
  if (paidDayShape(manifest) && runsPaidDay(contract.protocolVersion) && typeof contract.stakeMsat === 'bigint' && contract.stakeMsat > 0n) {
    const want = dayExpiryBlocks(contract.networkId);
    if (want === null) return { ok: false, why: 'no signed network manifest names this network\'s fastest block interval: no paid day round is taken on it (kanban #5125)' };
    if (contract.stakeExpiryBlocks !== want)
      return { ok: false, why: `that paid day round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks expire ${want} blocks after its census height (2 x a day at the network's fastest block interval + 144, kanban #5125)` };
    return { ok: true, blocks: want, expiryHeight: dayLockExpiryHeight(contract) };
  }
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
