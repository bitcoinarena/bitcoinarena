// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH GRID SERIES' POSTING TO LOOK FOR NEXT, AND WHEN TO LOOK AGAIN (kanban #742, 2026-10-29 ~23:10Z: "Löse das im Code dass sowas
// verworfen wird in Zukunft"). Measured that night: emergency postings of 10-30 at 158103, after the day's lead emergency at 158082, were
// dropped by the test host seats within minutes, but second-host seat 1 still held three of them 30 min later and an hour before the day - under a
// load of 130-180 its chain view for them was still being read, the pass took that for "no posting" and looked again only after 10 min
// (ARENA_DUP_ASK_MS), one series per 2 s pass. A day that has begun is never decided, so a seat that misses the hour before it keeps the
// duplicate all day. Now: the day starting soonest is looked at first; a view still being read is asked again in 15 s; a series of a day
// that starts within DUP_SOON_MS is asked again every minute; only the rest waits DUP_ASK_MS.

import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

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
  const firstOf = (role, ok = () => true) => live.filter((r) => r.role === role && ok(r)).sort((a, b) => (a.height - b.height) || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0))[0];
  // THE EARLIEST PRIMARY IS KEPT BESIDE AN EMERGENCY (kanban #4419, 2026-12-04 ~23:00Z: an RPS emergency grid posted at 20:47Z - the day not yet
  // listed by any seat - made every seat drop the healthy primary 74419c9d before its day began, and 12-05 had no RPS round 00:00-01:54Z). An
  // emergency grid covers only what is left of the day; it never replaces a primary that may still play. At most three postings a day.
  // AN EMERGENCY GRID WHOSE COMMITTEES THE CENSUS CANNOT FILL (kanban #7703, `undrawn: true`, undrawnOn) does not lead: the duty pays for a second one of the
  // same version then, and every seat dropped it for the earlier. The undrawn one is kept too - none of its rounds is ever seated, and a drop is not taken back.
  const undrawn = live.filter((r) => r.role === 'emergency' && r.undrawn === true).map((r) => r.txid);
  const emergency = firstOf('emergency', (r) => r.undrawn !== true) || firstOf('emergency'), primary = firstOf('primary'), back = firstOf('backup');
  const lead = emergency || primary;
  return { lead, back, keep: new Set([emergency && emergency.txid, ...undrawn, primary && primary.txid, back && back.txid, ...(rows || []).filter((r) => !r.refused && seatedTxids.has(r.txid)).map((r) => r.txid)].filter(Boolean)) };
}

/**
 * WHETHER A DAY'S DROPS WAIT (kanban #5222): a posting not yet known to be on time or late (its beacon block not named yet in this seat's view,
 * `late` undefined, or of two emergency grids `undrawn` null) may still turn out late; while one of the day's lead candidates is undecided, nothing of that day is dropped - a drop is
 * not taken back, and a late lead would drop the drawable grid beside it. Backups never lead, so only emergency and primary rows count.
 */
export function dayDropWaits(rows) {
  const live = (rows || []).filter((r) => !r.refused && !r.late), emergencies = live.filter((r) => r.role === 'emergency');
  return live.some((r) => r.late === undefined && (r.role === 'emergency' || r.role === 'primary')) || (emergencies.length > 1 && emergencies.some((r) => r.undrawn === null));
}

/** Can a series' committees not be drawn on its census and beacon (kanban #7703), by its first round: true when a role draws fewer than `need`, false, or null: not known here yet. */
export function undrawnOn(roster, rid, contract, need) {
  const census = roster.censusFor(rid, null, { posted: contract }), seed = census && census.ok ? roster.seedFor(rid, contract) : null;
  if (!seed || !seed.ok) return null;
  const drawn = ['game', 'settlement'].map((role) => roster.committeeFor(rid, role, { posted: contract }));
  if (drawn.some((p) => !p || p.pending)) return null;
  return drawn.some((p) => !p.ok || p.drawn.length < need);
}

/**
 * THE SERIES OF THE ROUNDS THIS SEAT HOLDS A SEATING CERTIFICATE FOR: `read()` brings `series` (a Map keyed by series id hex) up to the store.
 * The pass read every certificate of the store each minute; now the first read does, and a later one looks only at the rounds whose
 * certificates were written or deleted since, listed by temp triggers (they see this connection's writes; no writer moves a row to another
 * round). A rowid would not find them: the prune frees rowids and a new certificate takes one again. A round's series is read once, at its first
 * certificate: none where the round is not stored by then, until a restart. Throws where there is no seating table yet.
 * A series missing here can cost a seated posting for good, so every WHOLE_READ_MS all certificates are read again, whatever wrote them.
 */
export const WHOLE_READ_MS = 3600000;
export function seatedSeries(db, { clock = () => performance.now() } = {}) {
  const series = new Map();   // series id hex -> the certified rounds of it
  const held = new Map(), gone = new Map();   // round id hex -> its series id hex (null: none): certified now / no certificate any more
  let watching = false, wholeAt = -Infinity;
  const seriesOf = (rid) => {
    try {
      const row = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(rid);
      const c = row ? decodeRoundContract(new Uint8Array(row.contract)) : null;
      return c && c.seriesId instanceof Uint8Array ? toHex(c.seriesId) : null;
    } catch { return null; }
  };
  const set = (rid, certified) => {
    const k = toHex(rid);
    if (held.has(k) === certified) return k;
    const from = certified ? gone : held, to = certified ? held : gone;
    const sid = from.has(k) ? from.get(k) : seriesOf(rid);
    from.delete(k); to.set(k, sid);
    if (!sid) return k;
    const n = (series.get(sid) || 0) + (certified ? 1 : -1);
    if (n) series.set(sid, n); else series.delete(sid);
    return k;
  };
  function read() {
    const inside = db.isTransaction;    // what is read here may be rolled back, and so would the triggers: all is read now and at the next read
    if (!watching && !inside) {
      db.exec('CREATE TEMP TABLE IF NOT EXISTS dup_certs_written (round_id BLOB)');
      for (const [ev, row] of [['INSERT', 'NEW'], ['DELETE', 'OLD']]) {
        db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS dup_certs_written_${ev.toLowerCase()} AFTER ${ev} ON main.seat_certs BEGIN INSERT INTO dup_certs_written (round_id) VALUES (${row}.round_id); END`);
      }
      watching = true;
    }
    if (inside || clock() - wholeAt >= WHOLE_READ_MS) {
      const missing = new Set(held.keys());
      for (const r of db.prepare('SELECT DISTINCT round_id FROM seat_certs').iterate()) missing.delete(set(r.round_id, true));   // row by row: all of them at once took longer
      for (const k of missing) set(fromHex(k), false);
      wholeAt = inside ? -Infinity : clock();
    }
    if (!watching) return;
    const written = db.prepare('SELECT DISTINCT round_id FROM dup_certs_written').all();
    if (!written.length) return;
    const certified = db.prepare('SELECT 1 FROM seat_certs WHERE round_id = ? LIMIT 1');
    for (const r of written) set(r.round_id, !!certified.get(r.round_id));
    db.prepare('DELETE FROM dup_certs_written').run();
  }
  return { series, read };
}
