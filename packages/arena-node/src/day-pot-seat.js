// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID DAY ROUND AT THIS SEAT (kanban #5125, ruling 14997; protocol 43): the one reading every door of the seat asks - the stake secret
// (stake-secret.js), the forfeit (forfeit.js), the settlement (settlement.js) - so they all decide a lock's fate by the same day table.
//
// In a paid day round a lock's fate is not its own run's: it is the day's ranking (day-pot.js). A lock is RETURNED (forfeit door) when its
// row is `won` (the player is owed more than the lock) or when the day is void (refunded at once, rule 5); every other paid lock is CLAIMED
// (its stake secret released, the lock claimed into the settlement and the player paid back what the table owes it, 0 or a low place's part).
// The table is read only once the day is decided: the round's results window is over and every entry this seat holds is FINAL or VOID here.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { dayPotTable } from '../../arena-protocol/src/day-pot.js';
import { FINAL } from '../../arena-protocol/src/objection.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { resultFinality, settledResult } from './finality.js';
import { runId } from './verdict.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { dayLockExpiryHeight, DAY_LOCK_MIN_LEFT } from '../../arena-protocol/src/lock-expiry.js';

/** The day of round `roundIdBytes` if it is a PAID day round this seat hosts (round.dayOf), else null. */
export function paidDayOf(round, roundIdBytes) {
  const row = round && typeof round.get === 'function' ? round.get(roundIdBytes) : null;
  if (!row || typeof round.dayOf !== 'function') return null;
  let contract; try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return null; }
  const day = round.dayOf(contract);
  return day && day.paid ? { day, contract } : null;
}

/** The absolute lock expiry height of a PAID day round (lock-expiry.js dayLockExpiryHeight, ruling on #5202 point 1), or null for any other round. */
export function dayExpiryHeightOf(round, contract) {
  if (!round || typeof round.dayOf !== 'function' || !contract) return null;
  let day = null; try { day = round.dayOf(contract); } catch { day = null; }
  return day && day.paid ? dayLockExpiryHeight(contract) : null;
}

/**
 * THE SAFETY NET OF RULE 6 (ruling 14997 rule 6, kept by the ruling on #5202 point 1): every lock of a paid day round expires at one height; once
 * the chain is within DAY_LOCK_MIN_LEFT blocks of it before the day is settled, the committee refunds every entry and claims nothing. `tip` the
 * chain height a settlement read (settlement.js #dayPlan). Kept on the round for this process once seen - the chain only grows; a seat that
 * restarts sees it again at its next settlement try. -> the why, or null.
 */
export function noteDayTip(round, roundIdBytes, contract, tip) {
  if (dayInSettlement(round, roundIdBytes)) return null;
  const h = dayLockExpiryHeight(contract);
  if (h === null || !Number.isInteger(tip)) return dayExpiryNear(round, roundIdBytes);
  if (h - tip < DAY_LOCK_MIN_LEFT) {
    const near = round.dayExpiryNear || (round.dayExpiryNear = new Map());
    const k = toHex(roundIdBytes);
    if (!near.has(k)) near.set(k, `chain height ${tip}, the locks expire at ${h}: fewer than ${DAY_LOCK_MIN_LEFT} blocks left`);
  }
  return dayExpiryNear(round, roundIdBytes);
}
const dayExpiryNear = (round, roundIdBytes) => (round && round.dayExpiryNear && !dayInSettlement(round, roundIdBytes) ? round.dayExpiryNear.get(toHex(roundIdBytes)) || null : null);

/**
 * IS THE DAY IN ITS SETTLEMENT (ruling on #5221 point 4)? Once any of its settlement transactions is ACCEPTED BY THE FEDERATION - a row is made
 * ACCEPTED only on the guardians' word that it landed, a shared fact - rule 6's safety net no longer refunds the day: the batches left are settled
 * as planned, and a lock that expires before its batch lands goes back to its player by its own expiry (that batch's payouts are not made, every
 * other batch's fractions stand). Before any is accepted, the net applies as before.
 */
export function dayInSettlement(round, roundIdBytes) {
  if (!round) return false;
  const one = typeof round.lockSettlement === 'function' ? round.lockSettlement(roundIdBytes) : null;
  if (one && one.state === 'ACCEPTED') return true;
  const parts = typeof round.fedLockSettlementsOf === 'function' ? round.fedLockSettlementsOf(roundIdBytes) || [] : [];
  return parts.some((r) => r.state === 'ACCEPTED');
}

/**
 * THE FINAL'S RESULT (ruling on #5202 point 3): the run's FINAL - its threshold-signed run id - is the evidence, not this seat's own signature. The
 * result is this seat's own (or the committee's re-run, settledResult) when it holds one; otherwise any result it holds from a peer whose run id
 * is the FINAL's (results reach every seat by the round's result exchange). null when it holds none: then this seat abstains.
 */
export function finalResultOf(round, roundIdBytes, entryIdBytes, standing, { settledOf = settledResult } = {}) {
  const own = settledOf(round, roundIdBytes, entryIdBytes, standing);
  if (own) return own;
  const want = standing && standing.runId ? (typeof standing.runId === 'string' ? standing.runId : toHex(standing.runId)) : null;
  if (!want || typeof round.results !== 'function') return null;
  for (const r of round.results(roundIdBytes, entryIdBytes)) {
    let res; try { res = decodePlayerResult(splitSignedResult(r.bytes).body); } catch { continue; }
    let id; try { id = toHex(runId(res)); } catch { continue; }
    if (id === want) return res;
  }
  return null;
}

/**
 * THE DAY'S TABLE AS THIS SEAT HOLDS IT: { ok: true, table, entries } once every entry is FINAL (or VOID) here, else { ok: false, why }
 * (not decided yet: nothing moves). An entry whose stake this seat never saw is no paid entry (its lock is not the round's here).
 * A FINAL run whose result this seat cannot obtain (ruling on #5202 point 3): { ok: false, abstain: true, why } - it builds no table, signs no
 * ack and is not slashed; it never builds one on a missing score.
 * `finalityOf` / `settledOf` injectable for tests.
 */
export function dayPotOfRound(round, roundIdBytes, { finalityOf = resultFinality, settledOf = settledResult } = {}) {
  const paid = paidDayOf(round, roundIdBytes);
  if (!paid) return { ok: false, why: 'that round is no paid day round' };
  const entries = [];
  for (const { entryId, entry } of round.entriesOf(roundIdBytes)) {
    let st; try { st = finalityOf(round, roundIdBytes, entryId); } catch (e) { return { ok: false, why: `entry ${toHex(entryId).slice(0, 16)}'s result cannot be read: ${e.message}` }; }
    let outcome = null, score = null;
    if (st.state === FINAL) {
      const r = finalResultOf(round, roundIdBytes, entryId, st, { settledOf });
      if (!r) return { ok: false, abstain: true, why: `entry ${toHex(entryId).slice(0, 16)} is FINAL and this seat holds no result of its FINAL run: it abstains (no table, no ack)` };
      outcome = r.outcome; score = r.score;
    } else if (st.state === 'VOID' || st.state === 'FORFEIT') outcome = st.state;   // a no-quorum outcome (payout.js noQuorumOutcome)
    else return { ok: false, why: `entry ${toHex(entryId).slice(0, 16)} is not decided here yet (${st.state || st.why || 'no result'})` };
    const voided = round.entryVoid && round.entryVoid(entryId);
    const staked = entry.stakeMsat > 0n && (!round.stakeSeen || !!round.stakeSeen(entryId));
    entries.push({ entryId: toHex(entryId), entryIdBytes: entryId, pubkey: entry.playerPubkey, attempt: entry.attempt,
      stakeMsat: staked ? entry.stakeMsat : 0n, feeMsat: staked ? entry.feeMsat : 0n, donationMsat: staked ? entry.donationMsat : 0n,
      feePreimage: entry.feePreimage, outcome: voided ? 'ENTRY_VOID' : outcome, score, bot: entry.bot === true });
  }
  let table; try { table = dayPotTable({ entries, expiryNear: dayExpiryNear(round, roundIdBytes) }); } catch (e) { return { ok: false, why: e.message }; }
  return { ok: true, table, entries, contract: paid.contract, day: paid.day };
}

/** What becomes of ENTRY's lock in a paid day round: { ok, action: 'RETURN' | 'CLAIM' | 'NONE', row } or { ok: false, why } (not decided). */
export function dayLockFate(round, roundIdBytes, entryIdBytes, opts) {
  const got = dayPotOfRound(round, roundIdBytes, opts);
  if (!got.ok) return got;
  const row = got.table.rows.find((r) => r.entryId === toHex(entryIdBytes));
  if (!row) return { ok: true, action: 'NONE', why: 'that entry holds no paid lock of the day (a later attempt stakes nothing)' };
  if (got.table.refunded) return { ok: true, action: 'RETURN', row, why: `the day is void: ${got.table.why}` };
  if (row.won) return { ok: true, action: 'RETURN', row, why: `the day's ranking owes that player ${row.payoutMsat} msat, more than its lock: the lock is its own, the rest is paid` };
  return { ok: true, action: 'CLAIM', row, why: `the day's ranking owes that player ${row.payoutMsat} msat of its ${row.netMsat} msat lock: the lock is claimed into the pot` };
}
