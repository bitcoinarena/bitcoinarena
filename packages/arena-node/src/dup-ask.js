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
