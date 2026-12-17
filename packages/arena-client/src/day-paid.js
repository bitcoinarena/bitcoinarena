// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID DAY ROUND, AS THE LOGIN PAGE JOINS AND SHOWS IT (kanban #5125; spec ruling 14997 rules 1, 3, 4, 6, 9 and ruling 15371 points 1, 2, 4, 5;
// protocol 43). Orange Pill Run's day costs 100 sat a player a day: the day's FIRST attempt (attempt 0) is the paid join - its stake, fee and
// donation as any paid game's - and attempts 1-4 stake nothing, taken only once the player holds attempt 0 (day-round.js dayEntryFits at every
// seat). Nothing here is trusted by a seat; it keeps the page from paying for an entry the seats refuse, and says why in words.
//
//   THE LOCK'S EXPIRY IS ONE ABSOLUTE HEIGHT (ruling 15371 point 1): the round contract's census height + its stake_expiry_blocks (the span the
//     signed network manifest fixes). The lock client makes expiration = the federation's block count + a delta, so the page reads the count
//     just before the lock and asks for delta = height - count; a lock whose built expiration is not the height is never named in an entry (the
//     seats refuse it: it comes back to the player at its own expiry). Too close to the height (144 blocks or less left) no lock is made.
//   ONE ROUND, AT MOST 500 PLAYERS (point 4, raised from 50 by the ruling on #5221 point 3): a board that says `full` refuses attempt 0 before
//     anything is paid - "today's round is full".
//   THE POT ON THE PAGE (rule 9): the pot, the payout table for the players so far, the player's best score and place, the federation the
//     round's locks are in (point 5), bots marked (point 2), and plainly: 100 sat per day, 5 attempts, refunded if fewer than 3 players.
import { dayEntryOf, dayGameOf } from './day-entry.js';
import { holdShippedNetworkManifestsAsBuilt } from '../../arena-protocol/src/network-manifest.js';

// THE SIGNED NETWORK MANIFESTS AS THIS BUILD CARRIES THEM (ruling 15371 point 1): the page's custody check of a paid day round (contracts.js
// custodyFieldsAreValid -> lock-expiry.js stakeExpiryFits) reads the network's fastest block interval from them. Held once, when the bundle loads;
// the page has no curve and its bundle is the checked artifact - every seat verifies the signatures and checks the same number at its door.
holdShippedNetworkManifestsAsBuilt();

/** The protocol version from which a day round may stake (arena-protocol constants.js PAID_DAY_VERSION). */
export const DAY_PAID_FROM_VERSION = 43;
/** No lock is made with this many blocks or fewer left before the round's expiry height (arena-protocol lock-expiry.js DAY_LOCK_MIN_LEFT, the ruled 144). */
export const DAY_LOCK_LEFT_MIN = 144;
/** Below this many players a paid day is void and every entry refunded (day-pot.js DAY_POT_MIN_PLAYERS). */
export const DAY_PAID_MIN_PLAYERS = 3;
/** The most players one paid day round takes (arena-protocol day-pot.js DAY_POT_MAX_PLAYERS; ruling 15495 on #5221 point 3, rule 7's batches built). */
export const DAY_PAID_MAX_PLAYERS = 500;
/** The splits of rule 3, basis points of the pot (day-pot.js DAY_POT_SPLITS). */
const DAY_PAID_SPLITS = Object.freeze({ WINNER: [10000], TOP3: [6000, 2500, 1500], TOP5: [4000, 2500, 1500, 1200, 800] });

const dpHex = (b) => (typeof b === 'string' ? b.toLowerCase() : Array.from(b || [], (x) => x.toString(16).padStart(2, '0')).join(''));
const dpSat = (msat) => { const n = BigInt(msat || 0n); return n % 1000n === 0n ? `${n / 1000n}` : `${Number(n) / 1000}`; };
const dpOrdinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/** The day template's one stake in sat (0: a free day round), from the game's signed manifest (DUTY_KIND.DAY = 4). */
export function dayStakeSatOf(manifest) {
  const s = manifest && Array.isArray(manifest.duty) ? manifest.duty.find((x) => x && Number(x.kind) === 4) : null;
  return s && Array.isArray(s.stakesSat) && s.stakesSat.length === 1 ? BigInt(s.stakesSat[0]) : 0n;
}

/** Is this round (decoded contract) a paid day round of `manifest`'s game? A day game whose template stakes, a round of 43+ that stakes. */
export const isPaidDayRound = (round, manifest) => !!round && dayGameOf(manifest) && dayStakeSatOf(manifest) > 0n
  && Number(round.protocolVersion) >= DAY_PAID_FROM_VERSION && BigInt(round.stakeMsat || 0n) > 0n;

/** THE ROUND'S LOCK EXPIRY HEIGHT (ruling 15371 point 1): census height + stake_expiry_blocks, both of the signed round contract. */
export function paidDayExpiryHeight(round) {
  const h = Number(round && round.censusHeight), span = Number(round && round.stakeExpiryBlocks);
  if (!Number.isSafeInteger(h) || h < 0 || !Number.isSafeInteger(span) || span < 1) throw new Error('that round names no census height or lock span, so its locks have no expiry height');
  return h + span;
}

/**
 * THE DELTA THE LOCK CLIENT IS ASKED FOR: `expiryHeight` the round's, `blockCount` the federation's count read just before the lock.
 * -> { ok: true, delta } | { ok: false, why } (too close to the lock's end: nothing is locked).
 */
export function dayLockDelta({ expiryHeight, blockCount }) {
  const h = Number(expiryHeight), c = blockCount === null || blockCount === undefined || blockCount === '' ? NaN : Number(blockCount);
  if (!Number.isSafeInteger(h) || !Number.isSafeInteger(c) || c < 0) return { ok: false, why: 'the federation\'s block count was not read, so no lock is made for this day round' };
  const left = h - c;
  if (left <= DAY_LOCK_LEFT_MIN) return { ok: false, why: `this day round's locks end at federation block ${h}, ${left} blocks from now: too close to the lock's end, nothing is locked` };
  return { ok: true, delta: left };
}

/** Did the lock client build the lock at the round's height? (A block between the count's read and the lock moves it by one.) */
export function dayLockExpiryHolds({ expiryHeight, expiration }) {
  if (Number(expiration) === Number(expiryHeight)) return { ok: true };
  return { ok: false, why: `the lock was built to expire at federation block ${expiration}, and this day round's locks expire at ${expiryHeight} (a block came in between): `
    + 'the seats would refuse it, so no entry names it - it comes back to your key at its expiry. Press Play again' };
}

/** The pot the most boards name (an unsigned answer each: one seat's word never moves the page), or null when no board names one. */
export function dayPotOf(boards) {
  const pots = (Array.isArray(boards) ? boards : [boards]).map((b) => b && b.pot).filter((p) => p && typeof p === 'object' && !p.why);
  if (!pots.length) return null;
  const key = (p) => JSON.stringify([p.players, String(p.potMsat), !!p.full, p.expiryHeight ?? null, p.federation ?? null]);
  const votes = new Map();
  for (const p of pots) { const k = key(p); votes.set(k, { p, n: ((votes.get(k) || {}).n || 0) + 1 }); }
  return [...votes.values()].sort((a, b) => b.n - a.n)[0].p;
}

/**
 * THE JOIN OF A PAID DAY ROUND: dayEntryOf's attempt (the lowest this player has not played), and whether it pays. Attempt 0 is the day's paid
 * entry - refused before payment when the round is full; attempts 1.. are free. -> { ok, attempt, joinTick, paid, free } | { ok: false, why }
 */
export function paidDayJoinPlan({ boards, seats, playerHex, startMs, nowMs = Date.now() }) {
  const plan = dayEntryOf({ boards, seats, playerHex, startMs, nowMs });
  if (!plan.ok) return plan;
  const pot = dayPotOf(boards);
  if (plan.attempt === 0 && pot && (pot.full || Number(pot.players) >= Number(pot.maxPlayers || DAY_PAID_MAX_PLAYERS)))
    return { ok: false, why: `today's round is full: ${pot.players} players paid in, and one day round takes ${pot.maxPlayers || DAY_PAID_MAX_PLAYERS}. Nothing was paid` };
  return { ...plan, paid: plan.attempt === 0, free: plan.attempt > 0 };
}

/** A later attempt's round as the entry is built from it: the same round (its id kept), staking nothing - no lock, no fee, no donation. */
export const freeAttemptRound = (round, roundIdBytes) => Object.assign({}, round, { id: roundIdBytes, stakeMsat: 0n, orderStakeMsat: undefined });

/** The places paid for `players` players (rule 3), or null when the day would be void (rule 4). */
export function dayPayoutShares(players) {
  const n = Number(players);
  if (!Number.isInteger(n) || n < DAY_PAID_MIN_PLAYERS) return null;
  return n <= 4 ? DAY_PAID_SPLITS.WINNER : n <= 19 ? DAY_PAID_SPLITS.TOP3 : DAY_PAID_SPLITS.TOP5;
}

/** The payout table in words for `players` players. */
export function dayPayoutLine(players) {
  const s = dayPayoutShares(players);
  if (!s) return `${players || 0} player${Number(players) === 1 ? '' : 's'} so far: with fewer than ${DAY_PAID_MIN_PLAYERS} at the day's end every entry is refunded`;
  if (s.length === 1) return 'The winner takes the pot';
  return 'Payouts: ' + s.map((bps, i) => `${dpOrdinal(i + 1)} ${bps / 100} %`).join(' · ');
}

/** THE LINES THE PAGE SHOWS FOR A PAID DAY ROUND (rule 9): `pot` the board's (dayPotOf), `playerHex` this player's round key. */
export function dayPotLines({ pot, playerHex = '' }) {
  const lines = ['100 sat per day, 5 attempts, refunded if fewer than 3 players.'];
  if (!pot) return lines;
  const me = dpHex(playerHex);
  lines.push(`Pot: ${dpSat(pot.potMsat)} sat · ${pot.players} player${Number(pot.players) === 1 ? '' : 's'}${pot.full ? ' (full)' : ''}${pot.decided ? '' : ' so far'}`);
  lines.push(pot.refunded ? `Refunded: ${pot.why || 'too few players'}` : dayPayoutLine(pot.players));
  const ranking = Array.isArray(pot.ranking) ? pot.ranking : [];
  const mine = ranking.find((r) => dpHex(r.player) === me);
  if (mine) lines.push(`Your best: ${mine.best} · ${dpOrdinal(Number(mine.place))} place · payout ${dpSat(mine.payoutMsat)} sat`);
  for (const r of ranking.slice(0, 5)) lines.push(`${dpOrdinal(Number(r.place))} ${dpHex(r.player).slice(0, 8)}${r.bot ? ' (bot)' : ''} · ${r.best} · ${dpSat(r.payoutMsat)} sat`);
  if (pot.federation) lines.push(`Locks in federation ${dpHex(pot.federation).slice(0, 16)}`);
  return lines;
}
