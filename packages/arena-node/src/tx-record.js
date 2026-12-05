// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY ORDER'S TRANSACTION, KEPT AT THE SEAT (kanban #624, 2026-10-24: "each order that was executed gets a transaction id in upordown
// and in the account history. They point to explorer.bitcoinarena.io which records all transactions ... Also records the timing info we
// already display there and all relevant data"; "In the logs we need the txid too so tracing delays is 100% possible"). A transaction's id is
// its entry id - the hash of the entry contract, the same at every seat. Kept per id:
//
//   steps        each door the transaction passed at this seat (handout, entry, lock, fee-lock): arrival (UTC ms), each step's
//                offset, the answer's status and the whole time - the [steps] lines of step-log.js, as rows. A handout is kept under its
//                own id; the entry names it (vssSharesRef), so GET /tx joins the two.
//   round        what this seat did to settle the transaction's round (2026-10-24: "Also show who processed the round, e.g for
//                settlement and verify"): committed to its settlement, gave its signature share, combined it, took it from a peer,
//                saw it accepted - each with its time; GET /tx names the committees and the outcome's attestors beside them.
//   client       the page's own timings of the order (from the press: submitted, placed, lock, and its steps before the lock), handed
//                over by the page and signed with the order's session key, so no one but the player's page writes them.
//
// Rows older than KEEP_MS go; a transaction's entry, locks and settlement stay where the seat keeps them anyway.
import { createHash } from 'node:crypto';

export const KEEP_MS = 14 * 24 * 3600 * 1000;
export const TIMING_TAG = 'arena/tx-timing/v1';
const MAX_TIMING_BYTES = 8000;
// A TRANSACTION'S REFUSED STEPS ARE BOUNDED (kanban #1688): anyone can post a junk lock for a real entry id (public in GET /txs) and each
// refusal kept a row for 14 days, so one transaction's record grew without end and showed a stranger's attempts. The first refused rows
// of an id are kept; after MAX_REFUSED_ROWS a refusal stays only in the log line. Answered (2xx) steps are kept as before.
export const MAX_REFUSED_ROWS = 8;
// AND ITS ANSWERED STEPS, PER DOOR (kanban #2155, wf1489 a44 refute 46 of #1688): a player's verified lock is public (GET /order-locks), and
// a stranger who posts it again to POST /lock or POST /fee-lock is answered 201 - it does stake this very entry - so each replay kept one more
// row under the player's transaction for 14 days. An id keeps at most MAX_ANSWERED_ROWS_PER_DOOR answered (< 400) rows per door, the first
// ones (the player's own and a few honest retries); later ones stay only in the [steps] log line. One id's record is so at most
// MAX_REFUSED_ROWS + doors x MAX_ANSWERED_ROWS_PER_DOOR rows, whoever posts.
export const MAX_ANSWERED_ROWS_PER_DOOR = 4;
/** The most settlement steps kept for one round (kanban #4247): an honest round has a handful (committed, share, take, settle, per federation). */
export const ROUND_EVENTS_MOST = 64;

/** The bytes a page signs over its timing: the tag, the transaction id and the timing's JSON, hashed. */
export function timingMessage(idHex, timingJson) {
  return createHash('sha256').update(`${TIMING_TAG}\n${String(idHex).toLowerCase()}\n${timingJson}`).digest();
}

export function createTxRecord({ db, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS tx_steps (
    id     TEXT NOT NULL,
    kind   TEXT NOT NULL,
    at_ms  INTEGER NOT NULL,
    steps  TEXT NOT NULL,
    status INTEGER,
    ms     INTEGER,
    PRIMARY KEY (id, kind, at_ms)
  );
  CREATE TABLE IF NOT EXISTS tx_round_events (
    round   TEXT NOT NULL,
    at_ms   INTEGER NOT NULL,
    what    TEXT NOT NULL,
    detail  TEXT,
    PRIMARY KEY (round, at_ms, what)
  );
  CREATE TABLE IF NOT EXISTS tx_client_timing (
    id       TEXT PRIMARY KEY,
    timing   TEXT NOT NULL,
    kept_ms  INTEGER NOT NULL
  );`);
  const put = db.prepare('INSERT OR REPLACE INTO tx_steps (id, kind, at_ms, steps, status, ms) VALUES (?, ?, ?, ?, ?, ?)');
  const of = db.prepare('SELECT id, kind, at_ms, steps, status, ms FROM tx_steps WHERE id = ? ORDER BY at_ms');
  const refusedOf = db.prepare('SELECT COUNT(*) AS n FROM tx_steps WHERE id = ? AND status >= 400');
  const answeredOf = db.prepare('SELECT COUNT(*) AS n FROM tx_steps WHERE id = ? AND kind = ? AND (status IS NULL OR status < 400)');
  const putTiming = db.prepare('INSERT OR REPLACE INTO tx_client_timing (id, timing, kept_ms) VALUES (?, ?, ?)');
  const timingOf = db.prepare('SELECT timing, kept_ms FROM tx_client_timing WHERE id = ?');
  const putRound = db.prepare('INSERT OR IGNORE INTO tx_round_events (round, at_ms, what, detail) VALUES (?, ?, ?, ?)');
  const roundOf = db.prepare('SELECT at_ms, what, detail FROM tx_round_events WHERE round = ? ORDER BY at_ms');
  const lastOf = db.prepare('SELECT what FROM tx_round_events WHERE round = ? ORDER BY at_ms DESC LIMIT 1');
  const sameOf = db.prepare('SELECT 1 FROM tx_round_events WHERE round = ? AND what = ? LIMIT 1');
  const countOf = db.prepare('SELECT count(*) AS n FROM tx_round_events WHERE round = ?');
  let pruned = 0;
  const prune = () => {
    if (now() - pruned < 3600000) return;
    pruned = now();
    db.prepare('DELETE FROM tx_steps WHERE at_ms < ?').run(now() - KEEP_MS);
    db.prepare('DELETE FROM tx_client_timing WHERE kept_ms < ?').run(now() - KEEP_MS);
    db.prepare('DELETE FROM tx_round_events WHERE at_ms < ?').run(now() - KEEP_MS);
  };
  return {
    /** step-log.js's `keep`: one door's line, as a row - only a request that named its transaction. */
    keep({ kind, id, t0, steps, status, ms }) {
      if (!/^[0-9a-f]{64}$/.test(String(id))) return;
      try {
        if (Number(status) >= 400) { if (Number(refusedOf.get(String(id)).n) >= MAX_REFUSED_ROWS) return; }   // (kanban #1688)
        else if (Number(answeredOf.get(String(id), String(kind)).n) >= MAX_ANSWERED_ROWS_PER_DOOR) return;   // (kanban #2155)
        put.run(String(id), String(kind), Number(t0), JSON.stringify(steps), Number(status) || null, Number(ms) || null); prune(); } catch { /* the log line stands */ }
    },
    /** kanban #4204: one door's rows of a transaction let go (a loose handout replaced under the cap): its line goes with it */
    forget(id, kind) { try { db.prepare('DELETE FROM tx_steps WHERE id = ? AND kind = ?').run(String(id), String(kind)); } catch { /* kept until KEEP_MS */ } },
    /** Every door a transaction passed here, oldest first: [{ door, atMs, at, steps, status, ms }]. */
    steps(ids) {
      const out = [];
      for (const id of ids.filter((x) => /^[0-9a-f]{64}$/.test(String(x)))) {
        for (const r of of.all(String(id))) out.push({ door: r.kind, atMs: Number(r.at_ms), at: new Date(Number(r.at_ms)).toISOString(), steps: JSON.parse(r.steps), status: r.status, ms: r.ms });
      }
      return out.sort((a, b) => a.atMs - b.atMs);
    },
    /** One thing this seat did to settle a round; the same thing said again in a row is kept once (a settle asked again). */
    keepRound({ round, what, detail = null }) {
      if (!/^[0-9a-f]{64}$/.test(String(round))) return;
      try {
        const last = lastOf.get(String(round));
        if (last && last.what === String(what)) return;
        // EACH THING ONCE PER ROUND, AND AT MOST ROUND_EVENTS_MOST OF THEM (kanban #4247, audit #4138): only the same thing twice IN A ROW was
        // kept once, so a stranger alternating POST /settle-commit and /settle-share (both answer anybody) wrote a row per request, kept 14 days
        // (300 rows from 300 requests measured) - a seat's disk filled from one client. A step said again later is the step already kept
        if (sameOf.get(String(round), String(what))) return;
        if (countOf.get(String(round)).n >= ROUND_EVENTS_MOST) return;
        putRound.run(String(round), now(), String(what), detail === null ? null : String(detail).slice(0, 300)); prune();
      } catch { /* the log stands */ }
    },
    /** What this seat did to settle a round, oldest first: [{ at, atMs, what, detail }]. */
    roundEvents(round) {
      return roundOf.all(String(round)).map((r) => ({ atMs: Number(r.at_ms), at: new Date(Number(r.at_ms)).toISOString(), what: r.what, detail: r.detail }));
    },
    /** The page's timing, kept once its signature stands (the caller checks it). */
    keepClientTiming(id, timingJson) {
      if (String(timingJson).length > MAX_TIMING_BYTES) return { ok: false, why: `a timing is at most ${MAX_TIMING_BYTES} bytes` };
      putTiming.run(String(id), String(timingJson), now());
      return { ok: true };
    },
    clientTiming(id) {
      const r = timingOf.get(String(id));
      if (!r) return null;
      try { return { ...JSON.parse(r.timing), keptAt: new Date(Number(r.kept_ms)).toISOString() }; } catch { return null; }
    },
  };
}
