// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH GRID SERIES' POSTING TO LOOK FOR NEXT, AND WHEN TO LOOK AGAIN (kanban #742, 2026-10-29 ~23:10Z: "Löse das im Code dass sowas
// verworfen wird in Zukunft"). Measured that night: emergency postings of 10-30 at 158103, after the day's lead emergency at 158082, were
// dropped by the test host seats within minutes, but second-host seat 1 still held three of them 30 min later and an hour before the day - under a
// load of 130-180 its chain view for them was still being read, the pass took that for "no posting" and looked again only after 10 min
// (ARENA_DUP_ASK_MS), one series per 2 s pass. A day that has begun is never decided, so a seat that misses the hour before it keeps the
// duplicate all day. Now: the day starting soonest is looked at first; a view still being read is asked again in 15 s; a series of a day
// that starts within DUP_SOON_MS is asked again every minute; only the rest waits DUP_ASK_MS.

export const DUP_SOON_MS = 6 * 3600000;
export const DUP_SOON_ASK_MS = 60000;
export const DUP_PENDING_ASK_MS = 15000;

/** When a series not decided yet may be asked again: `at` its last ask, `pending` whether that ask found its chain view still being read. */
export function askAgainAt({ at, pending, startMs, now, askMs, soonMs = DUP_SOON_MS }) {
  if (!at) return 0;
  if (pending) return at + DUP_PENDING_ASK_MS;
  return at + (startMs - now < soonMs ? DUP_SOON_ASK_MS : askMs);
}

/**
 * The next series to look for: of `rows` ({ k, startMs }, the grid series not decided yet), those whose ask is due (`asked`: k -> { at,
 * pending }), the one whose day starts soonest. Null when none is due.
 */
export function nextToAsk(rows, { asked, now, askMs, soonMs = DUP_SOON_MS }) {
  let best = null;
  for (const r of rows) {
    const a = asked.get(r.k) || {};
    if (now < askAgainAt({ at: a.at, pending: a.pending, startMs: r.startMs, now, askMs, soonMs })) continue;
    if (!best || r.startMs < best.startMs) best = r;
  }
  return best;
}

/**
 * THE POSTINGS A SEAT HOLDS FOR ONE GAME, FEDERATION AND DAY (kanban #742): the earliest emergency posting, the earliest primary (kept beside
 * the emergency since kanban #4419), and the earliest backup - by height, then txid - and every posting with a seated round. A ROW THIS SEAT REFUSES (kanban #3380,
 * `refused: true` - its config not one its core runs) is no posting of the day: it does not take the lead, so on 2026-11-23 the valid
 * emergency grid after three refused ones is the one held. -> Set of txids kept (refused rows are not in it, and are not dropped for it)
 */
export function dayPostingsKept(rows, seatedTxids = new Set()) {
  // A LATE POSTING IS NO POSTING OF THE DAY EITHER (kanban #5222, 2026-12-17: Up/Down v31's emergency grid 6cc796d0, confirmed at 166720 after
  // its beacon block 166718, was held as the day's lead - every round of it refused, "not below its beacon block" - and every seat dropped the
  // drawable emergency grid ffa76b01 (166732, beacon 166741) beside it; the day had no v31 round that could be seated). `late: true` - published
  // at or after its own beacon block - does not take the lead and is not kept, so it is dropped like any other posting beside the lead.
  const live = (rows || []).filter((r) => !r.refused && !r.late);
  const firstOf = (role) => live.filter((r) => r.role === role).sort((a, b) => (a.height - b.height) || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0))[0];
  // THE EARLIEST PRIMARY IS KEPT BESIDE AN EMERGENCY (kanban #4419, 2026-12-04 ~23:00Z: an RPS emergency grid posted at 20:47Z - the day not yet
  // listed by any seat - made every seat drop the healthy primary 74419c9d before its day began, and 12-05 had no RPS round 00:00-01:54Z). An
  // emergency grid covers only what is left of the day; it never replaces a primary that may still play. At most three postings a day.
  const emergency = firstOf('emergency'), primary = firstOf('primary'), back = firstOf('backup');
  const lead = emergency || primary;
  return { lead, back, keep: new Set([emergency && emergency.txid, primary && primary.txid, back && back.txid, ...(rows || []).filter((r) => !r.refused && seatedTxids.has(r.txid)).map((r) => r.txid)].filter(Boolean)) };
}

/**
 * WHETHER A DAY'S DROPS WAIT (kanban #5222): a posting not yet known to be on time or late (its beacon block not named yet in this seat's view,
 * `late` undefined) may still turn out late; while one of the day's lead candidates is undecided, nothing of that day is dropped - a drop is
 * not taken back, and a late lead would drop the drawable grid beside it. Backups never lead, so only emergency and primary rows count.
 */
export function dayDropWaits(rows) {
  return (rows || []).some((r) => !r.refused && r.late === undefined && (r.role === 'emergency' || r.role === 'primary'));
}
