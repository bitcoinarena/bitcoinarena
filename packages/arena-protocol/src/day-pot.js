// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAID DAY ROUND'S POT (kanban #5125; spec ruling 14997 on the owner's decision of 2026-12-15 "Orange Pill Run becomes a paid round,
// 100 sats"; protocol PAID_DAY_VERSION = 43, its own activation (owner 2026-12-16)). Everything here is decided from signed bytes alone - the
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
//   6. A LOCK OUTLIVES THE DAY: the round names stake_expiry_blocks = 2 x a day's blocks at the network's fastest block time + 144
//      (lock-expiry.js dayExpiryBlocks), checked with the contract; every lock is made for exactly that span.
//   7. MANY ENTRIES settle in batches of at most 50 inputs a transaction - stake and fee locks together, ordered by lock id (dayPotBatches),
//      the same at every seat (ruling on #5221). The day's plan is decided once and every batch transaction pays every payout of it the same
//      fraction of its own spendable pot (dayBatchSplit, the rule of a round in several federations); each batch has its own nonce.
//
// The table has the shape a scalar market's has (lock-settlement.js attestedLockSettlement): a row per paid entry, `netMsat` what its lock
// holds, `payoutMsat` what the player is owed back, `won` when that is more than the lock - so a winner keeps its lock and is paid the
// excess, every other lock is claimed and its row paid what it is owed (0 for an unplaced player, a part for a low place).
import { runsPaidDay, PAID_DAY_VERSION } from './constants.js';
import { netStakeMsat, DELIVERED, FAILED, isRefund } from './payout.js';
import { toHex } from './hash.js';
import { dayRoundOf } from './day-round.js';
import { sha256 } from './hash.js';
import { splitByFederation } from './federation-settlement.js';

export { PAID_DAY_VERSION };
/** Below this many players a paid day is void and every entry refunded (rule 4). */
export const DAY_POT_MIN_PLAYERS = 3;
/**
 * The most players a paid day round takes (ruling on #5221 point 3, replacing #5202 point 4's 50 now that rule 7's batches are built): 500 paid
 * entries - 1,000 inputs, 20 batches. The 501st is refused at the lock, before any payment, by name ("today's round is full"). Raised only after a
 * measured settlement of a full day on testnet.
 */
export const DAY_POT_MAX_PLAYERS = 500;
/** The words the 51st entry is refused with (the page says the same before it locks anything). */
export const DAY_POT_FULL_WHY = `today's round is full: a paid day round takes ${DAY_POT_MAX_PLAYERS} players`;

/**
 * THE PAID DAY DOOR (kanban #5125; ruling on #5202 points 2 and 4): may this entry be taken? `paidKeys` the player keys (hex) holding a paid entry
 * (attempt 0) of the round already, `network` the round's network name. A later attempt (stakes nothing) always passes here. -> { ok } | { ok: false, why }
 *   - the 51st paid entry is refused: the round is full;
 *   - on MAINNET no declared bot enters a paid day round (a bot run by an operator, a seat owner or the project would let the house take the
 *     players' pots); on testnet a bot that pays is a player of the pot, and the board marks it.
 */
export function dayDoorFits({ day, entry, paidKeys = [], network = null }) {
  if (!day || !day.paid || !entry) return { ok: true };
  if (!(Number(entry.attempt) === 0 && typeof entry.stakeMsat === 'bigint' && entry.stakeMsat > 0n)) return { ok: true };
  if (entry.bot === true && network === 'mainnet') return { ok: false, why: 'no bot enters a paid day round on mainnet: the pot is the players\' (ruling on #5202 point 2)' };
  const me = hexOf(entry.playerPubkey || new Uint8Array());
  const others = new Set([...paidKeys].map((k) => hexOf(k)).filter((k) => k !== me));
  if (others.size >= DAY_POT_MAX_PLAYERS) return { ok: false, why: DAY_POT_FULL_WHY };
  return { ok: true };
}

/** The most inputs one settlement transaction of a day round claims (rule 7; ruling on #5221 point 2: stake and fee locks together). */
export const DAY_SETTLE_BATCH_MAX = 50;
/** The most batches a day round can have: DAY_POT_MAX_PLAYERS entries, each a stake and a fee lock. */
export const DAY_BATCHES_MOST = Math.ceil((DAY_POT_MAX_PLAYERS * 2) / DAY_SETTLE_BATCH_MAX);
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

/**
 * DOES THIS ROUND PAY BY A DAY POT (kanban #5125)? A paid day round of its game's manifest. The slash judges read such a round's settlement
 * table as a pool's (its rows name no entry, F is not the rank curve): only its claims and its ceiling are read, never F nor a "qualifier's"
 * claimed lock - a low place's lock is claimed by the day's table, whatever its own run.
 */
export function paysByDayPot(contract, manifest) {
  if (!contract || !manifest) return false;
  let d = null; try { d = dayRoundOf(contract, manifest); } catch { d = null; }
  return !!(d && d.ok && d.day.paid);
}

/** Does a run count for the day's ranking? A signed result that is DELIVERED or FAILED with a whole score; a walk-away, a void or a run still going does not. */
const scored = (e) => !!e && (e.outcome === DELIVERED || e.outcome === FAILED) && Number.isFinite(e.score);

/**
 * THE PLAYERS OF THE POT (rule 1): from every entry of the round [{ entryId, pubkey, attempt, stakeMsat, feeMsat, donationMsat, outcome, score, bot }]
 * -> { players: [{ pubkey, paid, best, bot }], extra: [entries] }. `bot` the paid entry's declared bot flag: a bot that pays is a player (testnet,
 * ruling on #5202 point 2), marked on the board. `paid` is the key's staked entry (its lowest entry id if a key somehow holds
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
    byKey.set(k, { pubkey: e.pubkey, key: k, paid: e, best: null, bot: e.bot === true });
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
// `expiryNear` (ruling on #5202 point 1, ruling 14997 rule 6's safety net): set (a why) when the chain neared the round's lock expiry height before
// the settlement - the committee refunds every entry and claims nothing (all locks of the round expire at the one height)
export function dayPotTable({ entries, expiryNear = null }) {
  const { players, extra } = dayPotPlayers(entries);
  const refundRow = (e) => ({ entryId: hexOf(e.entryId), pubkey: e.pubkey, netMsat: netStakeMsat(e), payoutMsat: netStakeMsat(e), won: false });
  const potMsat = players.reduce((s, p) => s + netStakeMsat(p.paid), 0n);
  const ranked = players.filter((p) => p.best !== null).sort((a, b) => (b.best !== a.best ? b.best - a.best : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const shares = dayPotShares(players.length);
  const voided = (why) => ({ refunded: true, why, players: players.length, potMsat, shares: null, ranking: [],
    rows: [...players.map((p) => refundRow(p.paid)), ...extra.filter((e) => !isRefund(e.outcome)).map(refundRow)] });
  if (expiryNear) return voided(`the chain neared the round's lock expiry before the settlement (${expiryNear}): every entry is refunded`);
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
    for (const p of group) ranking.push({ place: i + 1, pubkey: p.pubkey, best: p.best, bot: p.bot });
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
 * RULE 6, AS THE ROUND'S OWN NUMBER: a paid day round names stake_expiry_blocks = 2 x the blocks of a whole day at its network's fastest block
 * time (lock-expiry.js FASTEST_BLOCK_MS; mainnet, named there by none, 10 min) + 144. Every lock of the day - made at any time of it - then
 * lasts past the day's settlement by at least a day's blocks and the ruled 144, and the page and every seat read one number from the signed
 * contract (a lock's height is its expiration less it, stake-lock.js), never a median each measures apart. Kept in lock-expiry.js
 * (dayExpiryBlocks) so the contract check needs nothing of this file.
 */
export { dayExpiryBlocks } from './lock-expiry.js';

/**
 * RULE 7: THE SETTLEMENT'S CLAIMS IN BATCHES of at most DAY_SETTLE_BATCH_MAX inputs, ordered by lock id (the lock's outpoint, txid hex then
 * output index), stake and fee locks mixed (ruling on #5221 point 2), so every seat builds the same batches. `claims` [{ outpoint: { txid, outIdx }, ... }]
 * -> [[claim, ...], ...]
 */
export function dayPotBatches(claims, max = DAY_SETTLE_BATCH_MAX) {
  const lockId = (c) => `${hexOf(c.outpoint.txid)}:${String(BigInt(c.outpoint.outIdx)).padStart(10, '0')}`;
  const sorted = [...(claims || [])].sort((a, b) => (lockId(a) < lockId(b) ? -1 : lockId(a) > lockId(b) ? 1 : 0));
  const out = [];
  for (let i = 0; i < sorted.length; i += max) out.push(sorted.slice(i, i + max));
  return out;
}

const BATCH_NONCE_TAG = new TextEncoder().encode('arena day settlement batch v1');
const BATCH_SCOPE_TAG = new TextEncoder().encode('arena day settlement batch scope v1');
const u32be = (i) => Uint8Array.from([(i >>> 24) & 0xff, (i >>> 16) & 0xff, (i >>> 8) & 0xff, i & 0xff]);
const tagged = (tag, roundId, index) => {
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32) throw new Error('a round id is 32 bytes');
  if (!Number.isInteger(index) || index < 0) throw new Error('a batch index is a whole number');
  const m = new Uint8Array(tag.length + 36);
  m.set(tag); m.set(roundId, tag.length); m.set(u32be(index), tag.length + 32);
  return sha256(m);
};
/** A day batch transaction's nonce (ruling on #5221 point 5): H(tag || round id || batch index)[0:8] - another per batch, the same at every seat. */
export const dayBatchNonce = (roundId, index) => tagged(BATCH_NONCE_TAG, roundId, index).subarray(0, 8);
/**
 * A day batch's SCOPE: 32 bytes naming batch `index` of the round, the key its settlement row, its acks and its peers' asks go by (the seat's
 * per-part pipeline, as a federation's part of a round in several federations). Not a federation id: the batch's transaction is in the round's
 * one federation.
 */
export const dayBatchScope = (roundId, index) => tagged(BATCH_SCOPE_TAG, roundId, index);
/** Which batch a table's nonce names (0 ..), or null when it names none of a day round's. */
export function dayBatchOfNonce(roundId, nonce) {
  if (!(nonce instanceof Uint8Array) || nonce.length !== 8 || !(roundId instanceof Uint8Array) || roundId.length !== 32) return null;
  const want = hexOf(nonce);
  for (let i = 0; i < DAY_BATCHES_MOST; i++) if (hexOf(dayBatchNonce(roundId, i)) === want) return i;
  return null;
}

/** Does a day plan settle in batches? More claimed inputs (stake and fee) than one transaction takes. */
export const dayPlanBatched = (plan) => !!plan && Array.isArray(plan.claims) && plan.claims.length > DAY_SETTLE_BATCH_MAX;

/**
 * RULE 7, THE BATCH TRANSACTIONS (ruling on #5221 point 1, "A"): the day's ONE plan - decided with no fee, as a round in several federations'
 * (`plan`, attestedLockSettlement's answer) - split into one balanced transaction per batch: each claims its batch's locks (dayPotBatches over all
 * the plan's claims) and pays every payout of the plan the same fraction of its own spendable pot, priced by the federation's `fees` (the
 * splitByFederation rule: dust to the first payout, a part too small for its own output fee spread over the rest; a batch's fee locks whose fee
 * part reaches nobody stay unclaimed under `unreachedFeesStay`). Answers { ok, settlements: [{ batch, federation: scope hex, nonce, claims,
 * payouts, ... }] } in batch order - `federation` is the batch's scope (dayBatchScope), the key the seat's per-part rows go by.
 */
export function dayBatchSplit(plan, { roundId, fees, unreachedFeesStay = true }) {
  if (!plan || !plan.ok) return { ok: false, why: plan && plan.why ? plan.why : 'no day plan to split' };
  if (plan.nothing) return { ok: true, nothing: true, settlements: [] };
  const batches = dayPotBatches(plan.claims);
  if (batches.length > DAY_BATCHES_MOST) return { ok: false, why: `${plan.claims.length} inputs make ${batches.length} batches, and a day round has at most ${DAY_BATCHES_MOST}` };
  const at = new Map(), index = new Map();
  batches.forEach((b, i) => { const sc = hexOf(dayBatchScope(roundId, i)); index.set(sc, i); for (const c of b) at.set(batchOutKey(c.outpoint), sc); });
  const split = splitByFederation(plan, { roundId, federationOf: (o) => at.get(batchOutKey(o)) || null, feesOf: () => fees, unreachedFeesStay });
  if (!split.ok) return split;
  const settlements = split.settlements.map((s) => ({ ...s, batch: index.get(s.federation), nonce: dayBatchNonce(roundId, index.get(s.federation)) }))
    .sort((a, b) => a.batch - b.batch);
  return { ...split, settlements, batches: batches.length };
}
const batchOutKey = (o) => `${hexOf(o.txid)}:${String(BigInt(o.outIdx))}`;
