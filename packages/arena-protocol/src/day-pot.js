// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAID DAY ROUND'S POT (kanban #5125; spec ruling 14997 on the owner's decision of 2026-12-15 "Orange Pill Run becomes a paid round,
// 100 sats"; protocol PAID_DAY_VERSION = 42, one activation with #5109 and #4895). Everything here is decided from signed bytes alone - the
// entries, their signed results and the round's id - so every seat of the committee builds the same table, the same claims and the same
// batches:
//
//   1. ONE PAID ENTRY A PLAYER A DAY. A player (round key) stakes once: its attempt 0 carries the round's stake (100 sat); attempts 1.. stake
//      nothing. The best signed score over all of that player's attempts is the player's score. A key that holds no paid entry is no player
//      of the pot, whatever it played.
//   2. THE POT is the sum of the paid entries' net stakes (stake less the round's fee and donation, at the same fee rows as every other
//      paid game). The fee locks are settled as for any round.
//   3. THE SPLIT by the number of players: 3 or 4 - the winner takes the pot; 5 to 19 - 60 / 25 / 15 %; 20 or more - 40 / 25 / 15 / 12 / 8 %.
//      Players with the same best score share the places they cover equally, each share rounded down to the msat and the rest of the
//      group's division to its first member by key order. No tie-break by time. What the floors of the places leave goes to the first
//      member, by key order, of the first place. With fewer ranked players than places, the unused places' shares go to the ranked ones
//      pro rata to their places' shares (the same rule as a top split, payout.js).
//   4. FEWER THAN 3 PLAYERS (or none with a scored run): the day is VOID - every paid entry is refunded, its fee too.
//   5. A VOID DAY'S REFUNDS are the committee's at once (the table says `refunded`); a lock's expiry is only the fallback.
//   6. A LOCK OUTLIVES THE DAY: its expiry is the lock height + 2 x the expected blocks to the day's end (at the chain's median block time)
//      + 144 (dayLockExpiry); a seat refuses a lock that does not reach past the day by name (dayLockExpiryFits).
//   7. MANY ENTRIES settle in batches of at most 50 stake-lock inputs, ordered by lock id (dayPotBatches), the same at every seat.
//
// The table has the shape a scalar market's has (lock-settlement.js attestedLockSettlement): a row per paid entry, `netMsat` what its lock
// holds, `payoutMsat` what the player is owed back, `won` when that is more than the lock - so a winner keeps its lock and is paid the
// excess, every other lock is claimed and its row paid what it is owed (0 for an unplaced player, a part for a low place).
import { STAKE_EXPIRY_BLOCKS, runsPaidDay, PAID_DAY_VERSION } from './constants.js';
import { netStakeMsat, DELIVERED, FAILED, isRefund } from './payout.js';
import { toHex } from './hash.js';

export { PAID_DAY_VERSION };
/** Below this many players a paid day is void and every entry refunded (rule 4). */
export const DAY_POT_MIN_PLAYERS = 3;
/** The most stake-lock inputs one settlement transaction of a day round claims (rule 7). */
export const DAY_SETTLE_BATCH_MAX = 50;
/** The splits of rule 3, basis points of the pot. */
export const DAY_POT_SPLITS = Object.freeze({ WINNER: Object.freeze([10000]), TOP3: Object.freeze([6000, 2500, 1500]), TOP5: Object.freeze([4000, 2500, 1500, 1200, 800]) });

const hexOf = (b) => (typeof b === 'string' ? b.toLowerCase() : toHex(b));

/** The places paid for `players` players (rule 3), or null when the day is void (rule 4). */
export function dayPotShares(players) {
  const n = Number(players);
  if (!Number.isInteger(n) || n < DAY_POT_MIN_PLAYERS) return null;
  if (n <= 4) return [...DAY_POT_SPLITS.WINNER];
  if (n <= 19) return [...DAY_POT_SPLITS.TOP3];
  return [...DAY_POT_SPLITS.TOP5];
}

/** Is this round (decoded contract) a paid day round? Its game must be day-shaped (the caller asks dayRoundOf); this reads the bytes only. */
export const isPaidDayContract = (contract) => !!contract && runsPaidDay(contract.protocolVersion) && typeof contract.stakeMsat === 'bigint' && contract.stakeMsat > 0n;

/** Does a run count for the day's ranking? A signed result that is DELIVERED or FAILED with a whole score; a walk-away, a void or a run still going does not. */
const scored = (e) => !!e && (e.outcome === DELIVERED || e.outcome === FAILED) && Number.isFinite(e.score);

/**
 * THE PLAYERS OF THE POT (rule 1): from every entry of the round [{ entryId, pubkey, attempt, stakeMsat, feeMsat, donationMsat, outcome, score }]
 * -> { players: [{ pubkey, paid, best }], extra: [entries] }. `paid` is the key's staked entry (its lowest entry id if a key somehow holds
 * two - the others are `extra`, refunded whole); an entry voided on its own (a gone stake, ENTRY_VOID) is no player. `best` the best score
 * over all of that key's scored runs, or null.
 */
export function dayPotPlayers(entries) {
  const byKey = new Map(), extra = [];
  const sorted = [...(entries || [])].sort((a, b) => (hexOf(a.entryId) < hexOf(b.entryId) ? -1 : hexOf(a.entryId) > hexOf(b.entryId) ? 1 : 0));
  for (const e of sorted) {
    if (!(typeof e.stakeMsat === 'bigint' && e.stakeMsat > 0n)) continue;
    const k = hexOf(e.pubkey);
    if (isRefund(e.outcome)) { extra.push(e); continue; }
    if (byKey.has(k)) { extra.push(e); continue; }
    byKey.set(k, { pubkey: e.pubkey, key: k, paid: e, best: null });
  }
  for (const e of entries || []) {
    const p = byKey.get(hexOf(e.pubkey));
    if (p && scored(e) && (p.best === null || e.score > p.best)) p.best = e.score;
  }
  return { players: [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)), extra };
}

/**
 * THE DAY'S POT TABLE (rules 1-5). `entries` every entry of the round with its signed outcome and score (see dayPotPlayers).
 * -> { refunded, why?, players, potMsat, shares, ranking: [{ place, pubkey, best, payoutMsat }], rows: [{ entryId, pubkey, netMsat, payoutMsat, won }] }
 * The rows cover every paid entry (and every extra staked one, refunded whole); sum(payoutMsat) = sum(netMsat) exactly.
 */
export function dayPotTable({ entries }) {
  const { players, extra } = dayPotPlayers(entries);
  const refundRow = (e) => ({ entryId: hexOf(e.entryId), pubkey: e.pubkey, netMsat: netStakeMsat(e), payoutMsat: netStakeMsat(e), won: false });
  const potMsat = players.reduce((s, p) => s + netStakeMsat(p.paid), 0n);
  const ranked = players.filter((p) => p.best !== null).sort((a, b) => (b.best !== a.best ? b.best - a.best : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const shares = dayPotShares(players.length);
  const voided = (why) => ({ refunded: true, why, players: players.length, potMsat, shares: null, ranking: [],
    rows: [...players.map((p) => refundRow(p.paid)), ...extra.filter((e) => !isRefund(e.outcome)).map(refundRow)] });
  if (!shares) return voided(`${players.length} player(s) paid in: a paid day round needs ${DAY_POT_MIN_PLAYERS}, so every entry is refunded`);
  if (!ranked.length) return voided('no player has a scored run: every entry is refunded');
  // the places' weights over the places that are filled (rule 3: unused places' shares go pro rata to the filled ones)
  const filled = Math.min(shares.length, ranked.length);
  const w = shares.slice(0, filled).map(BigInt);
  const W = w.reduce((s, x) => s + x, 0n);
  const wAt = (p) => (p < filled ? w[p] : 0n);
  const owed = new Map(players.map((p) => [p.key, 0n]));
  const ranking = [];
  let handed = 0n, first = null;
  for (let i = 0; i < ranked.length;) {
    let j = i + 1;
    while (j < ranked.length && ranked[j].best === ranked[i].best) j++;
    const group = ranked.slice(i, j);   // already by key order inside the group
    let gw = 0n; for (let p = i; p < j; p++) gw += wAt(p);
    const amount = (potMsat * gw) / W;
    const each = amount / BigInt(group.length);
    group.forEach((p, n) => owed.set(p.key, each + (n === 0 ? amount - each * BigInt(group.length) : 0n)));
    handed += amount;
    if (first === null) first = group[0].key;
    for (const p of group) ranking.push({ place: i + 1, pubkey: p.pubkey, best: p.best });
    i = j;
  }
  owed.set(first, owed.get(first) + (potMsat - handed));
  for (const r of ranking) r.payoutMsat = owed.get(hexOf(r.pubkey));
  const rows = players.map((p) => { const net = netStakeMsat(p.paid), pay = owed.get(p.key);
    return { entryId: hexOf(p.paid.entryId), pubkey: p.pubkey, netMsat: net, payoutMsat: pay, won: pay > net }; })
    .concat(extra.filter((e) => !isRefund(e.outcome)).map(refundRow));
  const paid = rows.reduce((s, r) => s + r.payoutMsat, 0n), held = rows.reduce((s, r) => s + r.netMsat, 0n);
  if (paid !== held) throw new Error(`day pot invariant broken: ${paid} msat paid against ${held} held`);
  return { refunded: false, players: players.length, potMsat, shares, ranking, rows };
}

/**
 * RULE 6: THE EXPIRY OF A DAY ROUND'S LOCK, taken at `lockHeight` at `lockMs`, the day ending at `dayEndMs`, the chain's median block time
 * over its last 144 blocks `medianBlockMs`: lockHeight + 2 x ceil((dayEndMs - lockMs) / medianBlockMs) + 144. The page writes exactly this.
 */
export function dayLockExpiry({ lockHeight, lockMs, dayEndMs, medianBlockMs }) {
  const h = Number(lockHeight), left = BigInt(dayEndMs) - BigInt(lockMs), per = BigInt(medianBlockMs);
  if (!Number.isInteger(h) || h < 0) throw new Error('a lock height is a whole block height');
  if (per <= 0n) throw new Error('a median block time is more than 0 ms');
  const expected = left > 0n ? Number((left + per - 1n) / per) : 0;
  return h + 2 * expected + STAKE_EXPIRY_BLOCKS;
}

/**
 * DOES A DAY ROUND'S LOCK OUTLIVE THE DAY (rule 6)? A seat's median may differ a little from the page's, so a seat takes any expiry from
 * lockHeight + 1 x the expected blocks + 144 (the day and the ruled margin) to the page's number + 144 (no lock freezes a stake much past the
 * day). -> { ok, need, most } | { ok: false, why }
 */
export function dayLockExpiryFits({ expiryHeight, lockHeight, lockMs, dayEndMs, medianBlockMs }) {
  const page = dayLockExpiry({ lockHeight, lockMs, dayEndMs, medianBlockMs });
  const need = Number(lockHeight) + (page - Number(lockHeight) - STAKE_EXPIRY_BLOCKS) / 2 + STAKE_EXPIRY_BLOCKS;
  const most = page + STAKE_EXPIRY_BLOCKS;
  const x = Number(expiryHeight);
  if (!Number.isInteger(x)) return { ok: false, why: 'that lock names no whole expiry height' };
  if (x < need) return { ok: false, why: `that lock expires at height ${x}, before the day round is settled: a day round's lock lasts to at least ${need} (the day's expected blocks and 144), the page writes ${page}` };
  if (x > most) return { ok: false, why: `that lock expires at height ${x}: a day round's lock lasts at most to ${most} (the page's ${page} and 144), no longer` };
  return { ok: true, need, most, page };
}

/**
 * RULE 7: THE SETTLEMENT'S STAKE CLAIMS IN BATCHES of at most DAY_SETTLE_BATCH_MAX, ordered by lock id (the lock's outpoint, txid hex then
 * output index), so every seat builds the same batches. `claims` [{ outpoint: { txid, outIdx }, ... }] -> [[claim, ...], ...]
 */
export function dayPotBatches(claims, max = DAY_SETTLE_BATCH_MAX) {
  const lockId = (c) => `${hexOf(c.outpoint.txid)}:${String(BigInt(c.outpoint.outIdx)).padStart(10, '0')}`;
  const sorted = [...(claims || [])].sort((a, b) => (lockId(a) < lockId(b) ? -1 : lockId(a) > lockId(b) ? 1 : 0));
  const out = [];
  for (let i = 0; i < sorted.length; i += max) out.push(sorted.slice(i, i + max));
  return out;
}
