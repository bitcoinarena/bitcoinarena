// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUNDS POSTED AHEAD OF THEIR BEACON BEFORE A RESTART, FOUND AFTER THE SEAT LISTENS AND A SLICE AT A TIME (kanban #6008).
//
// server.js refills its set of rounds awaiting their beacon from the store at start (ORDER-2116): every round with no signer nodes whose
// committee time is less than ten minutes past. It was one query before the server listened - measured 2026-12-20 on a seat store copy
// (967,114 rounds, 29,176 of them with no signer nodes) 4.0-4.4 s of a 12.8 s start on the test machine, with the whole rounds table
// scanned; on the seat host under load the start before listen took ~114 s and the seat answered /games only 340 s after its restart.
// The same rows are now read in rowid slices, newest first, each slice its own turn of the loop, starting once the server listens. The
// set they fill is the same (the slices cover every rowid up to the highest at the start; a round stored later is added where it is
// posted); the 5 s assign pass takes each round as it arrives.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';

// where a RoundContract holds committee_time, as SQL's substr counts (from 1): 8 bytes big-endian behind fields that all have a fixed width in
// every version (arena-protocol contracts.js; posted-ahead-restart.test.js ties this number to the encoder)
const COMMITTEE_TIME_AT = 270;

/** The statement of unassignedRounds, for a range of rowids: its arguments are committeeTimeFrom(ms), the rowid before the range and its last. */
export const UNASSIGNED_ROUNDS = `SELECT round_id, contract FROM rounds r WHERE r.rowid > ?2 AND r.rowid <= ?3 AND substr(contract, ${COMMITTEE_TIME_AT}, 8) >= ?1 `
  + 'AND NOT EXISTS (SELECT 1 FROM signer_nodes s WHERE s.round_id = r.round_id)';
export const committeeTimeFrom = (ms) => { const from = Buffer.alloc(8); from.writeBigUInt64BE(ms > 0n ? ms : 0n); return from; };

/** Rowids read per slice: ~0.1 s of the loop on the test machine. */
export const REFILL_ROWIDS = 20000;

/**
 * Reads the rounds with no signer nodes whose committee time is at most ten minutes past `now()`, `rowids` rowids at a time from the
 * highest down; calls `add(roundIdHex)` for each. `next(fn)` runs the next slice (setImmediate by default); `stopped()` ends the walk.
 * Answers a promise that settles with the number added once every slice is read (or the walk was stopped or failed).
 */
export function refillPostedAhead(db, { now, add, rowids = REFILL_ROWIDS, next = (fn) => { const t = setImmediate(fn); if (t.unref) t.unref(); },
  stopped = () => false, log = (s) => console.error(s) } = {}) {
  return new Promise((resolve) => {
    let top, q, added = 0;
    try {
      top = Number(db.prepare('SELECT MAX(rowid) AS m FROM rounds').get().m || 0);
      q = db.prepare(UNASSIGNED_ROUNDS);   // only the ones not long past are read (kanban #5530)
    } catch (e) { log(`[round] posted rounds not re-read at start: ${e.message}`); resolve(0); return; }
    const step = () => {
      if (stopped() || top <= 0) { resolve(added); return; }
      try {
        const t = BigInt(now());
        for (const r of q.all(committeeTimeFrom(t - 600000n), Math.max(0, top - rowids), top)) {
          let c; try { c = decodeRoundContract(new Uint8Array(r.contract)); } catch { continue; }
          if (t <= c.committeeTimeMs + 600000n) { add(Buffer.from(r.round_id).toString('hex')); added++; }
        }
      } catch (e) { log(`[round] posted rounds not re-read at start: ${e.message}`); resolve(added); return; }
      top -= rowids;
      if (top > 0) next(step); else resolve(added);
    };
    next(step);
  });
}
