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

/** The day of round `roundIdBytes` if it is a PAID day round this seat hosts (round.dayOf), else null. */
export function paidDayOf(round, roundIdBytes) {
  const row = round && typeof round.get === 'function' ? round.get(roundIdBytes) : null;
  if (!row || typeof round.dayOf !== 'function') return null;
  let contract; try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return null; }
  const day = round.dayOf(contract);
  return day && day.paid ? { day, contract } : null;
}

/**
 * THE DAY'S TABLE AS THIS SEAT HOLDS IT: { ok: true, table, entries } once every entry is FINAL (or VOID) here, else { ok: false, why }
 * (not decided yet: nothing moves). An entry whose stake this seat never saw is no paid entry (its lock is not the round's here).
 * `finalityOf` / `settledOf` injectable for tests.
 */
export function dayPotOfRound(round, roundIdBytes, { finalityOf = resultFinality, settledOf = settledResult } = {}) {
  const paid = paidDayOf(round, roundIdBytes);
  if (!paid) return { ok: false, why: 'that round is no paid day round' };
  const entries = [];
  for (const { entryId, entry } of round.entriesOf(roundIdBytes)) {
    let st; try { st = finalityOf(round, roundIdBytes, entryId); } catch (e) { return { ok: false, why: `entry ${toHex(entryId).slice(0, 16)}'s result cannot be read: ${e.message}` }; }
    let outcome = null, score = null;
    if (st.state === FINAL) { const r = settledOf(round, roundIdBytes, entryId, st); if (r) { outcome = r.outcome; score = r.score; } }
    else if (st.state === 'VOID' || st.state === 'FORFEIT') outcome = st.state;   // a no-quorum outcome (payout.js noQuorumOutcome)
    else return { ok: false, why: `entry ${toHex(entryId).slice(0, 16)} is not decided here yet (${st.state || st.why || 'no result'})` };
    const voided = round.entryVoid && round.entryVoid(entryId);
    const staked = entry.stakeMsat > 0n && (!round.stakeSeen || !!round.stakeSeen(entryId));
    entries.push({ entryId: toHex(entryId), entryIdBytes: entryId, pubkey: entry.playerPubkey, attempt: entry.attempt,
      stakeMsat: staked ? entry.stakeMsat : 0n, feeMsat: staked ? entry.feeMsat : 0n, donationMsat: staked ? entry.donationMsat : 0n,
      feePreimage: entry.feePreimage, outcome: voided ? 'ENTRY_VOID' : outcome, score });
  }
  let table; try { table = dayPotTable({ entries }); } catch (e) { return { ok: false, why: e.message }; }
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
