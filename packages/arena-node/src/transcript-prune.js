// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TRANSCRIPTS LEAVE WITH THEIR CLAIM WINDOW (§342026-10-17: "Transcripts are deleted when the claim window
// ends, as §34 reads - not kept longer"). §34: "transcripts must be retained through the objection and claim windows by all seven
// nodes". Measured 2026-10-18 on seat 1: 447,137 tick rows (43.7 MB), 66,501 batches (25.0 MB) and 4,498 checkpoints (1.7 MB) over
// 246 rounds, none ever deleted.
//
// A round's transcript - its `ticks`, `batches` and `checkpoints` - is kept until the latest of its entry close and its close on this
// seat, plus its objection window W, plus its contract's claim_window_days; after that it is deleted. A contract that names no claim
// window (no rules block) keeps its transcript: there is no window to end. The round itself, its entries, receipts and results stay.
//
// THE ONE EXCEPTION TO §34 (kanban #6134, slash-keep.js): in a round with a slashed bond the transcript of a run a proof of that slash may rest on stays until the round's last escrow is
// closed, and a slash's fraud proof as long as slash-keep.js says, after a version 2 table for good.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { stallsOut } from '../../arena-protocol/src/stall.js';
import { SERIES_MAX_MS } from '../../arena-protocol/src/series.js';
import { slashNeeds } from './slash-keep.js';

export const DAY_MS = 86400000;
/** How often a seat looks (an hour: the windows are a day long). */
export const PRUNE_EVERY_MS = 3600000;

/**
 * Until when a round's transcript is kept, in ms: max(entry close, closed on this seat) + W + claim_window_days; null when the
 * contract names no claim window.
 */
export function transcriptKeptUntil(contract, closedMs = 0) {
  const days = contract && contract.rules ? contract.rules.claimWindowDays : null;
  if (!Number.isInteger(days)) return null;
  return Math.max(Number(contract.entryCloseMs), Number(closedMs || 0)) + Number(contract.objectionWindowMs) + days * DAY_MS;
}

/**
 * Delete the transcripts whose claim window has ended. `keptUntil(row)` answers a rounds row's deadline (default: its contract's,
 * above). Answers { pruned: [round ids hex], kept, rows } - rows deleted over the three tables.
 */
export function pruneTranscripts({ db, nowMs = Date.now(), keptUntil = (row) => transcriptKeptUntil(decodeRoundContract(new Uint8Array(row.contract)), row.closed_ms) }) {
  // kanban #4744: the per-tick events a /play batch carries (tapes, samples, liquidations, loads - TRANSCRIPT_EVENT_TABLES) are part of
  // the transcript and go with it; a round is found by them too, so the events a prune before this fix left behind go as well
  const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const tables = [...TRANSCRIPT_TABLES].filter((t) => present.has(t));
  const ids = db.prepare(tables.map((t) => `SELECT round_id FROM ${t} GROUP BY round_id`).join(' UNION ')).all();
  const roundOf = db.prepare('SELECT contract, closed_ms FROM rounds WHERE round_id = ?');
  // kanban #4606: the lag notes of a round (lag_refused_marks) go with its transcript - the marks they guard are gone with it
  const from = [...tables, 'lag_refused_marks'].filter((t) => present.has(t)), del = from.map((t) => db.prepare(`DELETE FROM ${t} WHERE round_id = ?`)), needs = slashNeeds(db);
  const pruned = []; let kept = 0, rows = 0;
  for (const { round_id: rid } of ids) {
    const row = roundOf.get(rid);
    let until = null;
    try { until = row ? keptUntil(row) : null; } catch { until = null; }
    if (until === null || nowMs < until) { kept += 1; continue; }
    const runs = needs.runsOf(rid), had = rows;
    if (!runs.length) for (const d of del) rows += Number(d.run(rid).changes);
    else for (const t of from) rows += Number(db.prepare(`DELETE FROM ${t} WHERE round_id = ? AND entry_id NOT IN (${runs.map(() => '?').join()})`).run(rid, ...runs).changes);
    if (runs.length && rows === had) { kept += 1; continue; }
    pruned.push(Buffer.from(rid).toString('hex'));
  }
  return { pruned, kept, rows };
}

// RELAYED TRANSCRIPTS LEAVE WITH THEM (kanban #1532): a transcript this seat keeps as a publication relay (PUT /transcript, the
// `relayed` table) goes when its round's claim window has ended, as the round's own transcript does. Its round is read from the
// bytes the door took: a transcript names it (type 0x09, version, round id), a head-to-head reveal record (33 or 65 bytes) names an
// entry this seat holds. Slash proofs and rows of no round: see below (kanban #1917).
//
// A RELAYED COPY IS NEVER KEPT FOR EVER (kanban #1725, #1795, refute of #1532): a round whose contract names no claim window (no rules
// block - the duty poster's DUTY_TEMPLATE) keeps its own transcript, but the copies the relay door took for it go RELAY_NO_WINDOW_DAYS
// after max(entry close, close here) + W; a copy whose round this seat no longer holds, or whose contract it cannot read, goes
// RELAY_NO_WINDOW_DAYS after the door took it (seen_ms). Otherwise one entry's junk in such a round kept the relay pool full for good.
//
// SLASH PROOFS AND UNKNOWN ROWS GO TOO (kanban #1917, refute 2 of #1532): a relayed slash proof names its round (the `round_id` column
// the slash door writes, or the proof's own bytes for a row from before) and goes with that round's claim window like its
// transcripts; a row whose round is read from nowhere goes RELAY_NO_WINDOW_DAYS after the door took it. Before, such rows were
// skipped and stayed for good, so a pool once full of them stayed full.
export const RELAY_NO_WINDOW_DAYS = 7;
export function relayedKeptUntil(contract, closedMs = 0) {
  const until = transcriptKeptUntil(contract, closedMs);
  if (until !== null) return until;
  return Math.max(Number(contract.entryCloseMs), Number(closedMs || 0)) + Number(contract.objectionWindowMs) + RELAY_NO_WINDOW_DAYS * DAY_MS;
}
export function pruneRelayed({ db, nowMs = Date.now(), keptUntil = (row) => relayedKeptUntil(decodeRoundContract(new Uint8Array(row.contract)), row.closed_ms) }) {
  const rows = db.prepare(`SELECT hash, seen_ms, CASE WHEN LENGTH(bytes) >= 67 AND SUBSTR(bytes, 1, 1) = x'09' THEN SUBSTR(bytes, 4, 32)
    WHEN LENGTH(bytes) IN (33, 65) THEN (SELECT round_id FROM entries WHERE entry_id = SUBSTR(relayed.bytes, 1, 32))
    WHEN LENGTH(bytes) > 199 AND SUBSTR(bytes, 1, 1) = x'0c' THEN SUBSTR(bytes, 4, 32)
    WHEN LENGTH(bytes) > 206 AND SUBSTR(bytes, 1, 1) = x'43' AND SUBSTR(bytes, 8, 1) = x'0c' THEN SUBSTR(bytes, 11, 32)
    ELSE round_id END AS rid, CASE WHEN LENGTH(bytes) IN (33, 65) THEN SUBSTR(bytes, 1, 32) ELSE entry_id END AS eid, kept_until FROM relayed`).all();   // 2.0 (port of #1917): a fraud proof's evidence names its round; else the door's round_id
  const roundOf = db.prepare('SELECT contract, closed_ms FROM rounds WHERE round_id = ?');
  const del = db.prepare('DELETE FROM relayed WHERE hash = ?');
  const untilOf = new Map(), needs = slashNeeds(db); let deleted = 0;
  const lastly = (seenMs) => Number(seenMs || 0) + RELAY_NO_WINDOW_DAYS * DAY_MS;
  for (const { hash, rid, eid, seen_ms: seenMs, kept_until: keptTill } of rows) {
    if (needs.proof(hash) || (rid && eid && needs.runsOf(rid).some((x) => Buffer.compare(x, eid) === 0))) continue;
    if (keptTill !== null && keptTill !== undefined && nowMs < Number(keptTill)) continue;   // kanban #4832: a kept federation slash proof stays its audit horizon
    if (!rid) { if (nowMs >= lastly(seenMs)) deleted += Number(del.run(hash).changes); continue; }   // kanban #1917: never kept for good
    const k = Buffer.from(rid).toString('hex');
    if (!untilOf.has(k)) {
      const row = roundOf.get(rid);
      let until = null;
      try { until = row ? keptUntil(row) : null; } catch { until = null; }
      untilOf.set(k, until);
    }
    const u = untilOf.get(k), until = Number.isFinite(u) ? u : lastly(seenMs);
    if (nowMs < until) continue;
    deleted += Number(del.run(hash).changes);
  }
  return { deleted };
}

// ROUNDS NOBODY USED LEAVE TOO (2026-10-18: "optimise cpu usage and space on nodes ... Make it lean"). Measured on
// seat 2: 272,857 rounds (233 MB of contracts) of which 316 ever had an entry; their committee and seating records - 1,803,671
// signer_nodes rows, 820,816 seat_presents, 460,725 seat_sigs, 265,768 round_beacons, 106,637 seat_certs - were never deleted, every
// start decoded all 272k contracts (server.js, the posted rounds re-read) and the seating agent held every certificate in memory.
//
// A round is UNUSED when no table outside its committee and seating set holds a row for it: no entry, lock, result, posting, market
// order, outcome, objection, forfeit, equivocation - whatever table a seat keeps per round, found from the schema, so a table added
// later counts by itself. An unused round goes, with every committee and seating row, once its end + W + its claim window has
// passed (a day where it names none). A used round is never touched here.
// `round_peers`: the seated nodes' addresses kept with the round (kanban #735) - a seating record, gone with the round
export const COMMITTEE_TABLES = Object.freeze(['rounds', 'signer_nodes', 'round_beacons', 'round_beacons_left', 'seat_presents', 'seat_sigs', 'seat_certs', 'seat_signed', 'seat_presigs', 'round_peers',
  // a seating's seated list and the members left for withholding (kanban #1509, #2140): seating rows, never a mark of use
  'seat_seatings', 'seat_withheld',
  // the seating agent's own bookkeeping (kanban #4192): when this seat signed (#2501) and a re-seat's anchor (#1020) - never a mark of use
  'seat_signed_at', 'seat_reseats',
  // kanban #4931: a peer's SEEN (#3932), this seat's seating moves and lower-list-hash flags (#4891), heartbeats (hb_*) and presence
  // certificates - what the committee wrote about the round, never a mark that anyone used it
  'seat_seen', 'seat_switched', 'seat_moved', 'seat_lower_stands', 'hb_beats', 'hb_heard', 'hb_certs', 'presence_certs',
  // the seating attempt a round of one is in (kanban #5099), and the complete seatings beside the one that stands (kanban #6477)
  'seat_attempts', 'seat_copies',
  // a loose handout (kanban #4199, audit #4138 q91-longrun-entry-1): POST /handout is free and open, so one stranger's handout kept any round
  // from the prune forever; a handout an entry used or a lock shows marks the round by that entry or lock table, never by itself
  'handouts',
  // what another seat showed of a player's lock (kanban #6149, pocket-locked.js): pocket_rounds marks the round while a claim can come, this row goes with it
  'pocket_locks_shown',
  // the seat's own look at the round's hosters and the stages its stall book is done with (kanban #6563), a PRESENT handed over as a proof
  // (#6809), the creator's signature over the round's id (#6874): written for rounds nobody entered
  'hosting_probes', 'stall_noted', 'presence_proofs', 'round_creators']);
// kanban #4744 (audit #4535 c1-longrun-play-1): a run's per-tick events (Round.batch writes them; Round.transcript serves them) are
// transcript rows too - before, nothing deleted them, so every run (and any stranger's free entries) grew the seat's disk for good and
// a pruned run still served its orphan events. Never a mark of use: an entry row marks its round.
const TRANSCRIPT_EVENT_TABLES = ['tapes', 'samples', 'liquidations', 'loads'];
export const TRANSCRIPT_TABLES = ['ticks', 'batches', 'checkpoints', ...TRANSCRIPT_EVENT_TABLES];
// A MARKER TABLE WHOSE ROW MARKS ITS ROUND ONLY UNDER A CONDITION (kanban #4671, audit #4535 c1-longrun-attest-2): a deadline VOID in
// market_states is what any read of an unused market round past its deadline persists (marketStateOf) - one unauthenticated GET /outcome, or
// the page's own GET /api/rounds - and it holds no evidence: nobody entered, nobody attested. Counted as a mark, it kept every unused market
// round with its committee and seating rows from the prune forever. A deadline VOID now marks nothing; every other market state (ATTESTED,
// FINAL, a dispute or game VOID) still marks its round. `p` the column prefix ('' in a SELECT, 'NEW.' in a trigger).
//
// AND THE DECISION OF A HEAD-TO-HEAD ROUND THAT DECIDED NOTHING (kanban #6563): until #3915 the close of a round nobody entered kept one, with no
// result and no reveal (863,304 rows on a seat, 2026-12-02). Only that exact text marks nothing; a decision that names an entry marks its round,
// and so does the entry itself. Nothing reads such a row: a close with no entry returns before it.
const EMPTY_DECISION = '{"results":{},"reveals":[]}';
export const MARK_WHEN = Object.freeze({ market_states: (p) => `NOT (${p}state = 'VOID' AND ${p}reason IS 'deadline')`,
  head_to_head_decisions: (p) => `${p}decision <> '${EMPTY_DECISION}'` });
const markWhere = (t, p = '') => (MARK_WHEN[t] ? MARK_WHEN[t](p) : '1');
/** At most this many rounds looked at in one pass: the backlog goes in steps, never one long stall of the seat. */
export const UNUSED_BATCH = 5000;
/** A seat's pass stops deleting after this long on the loop, and the next one goes on from there (kanban #6563: 900,000 rounds become free at once). */
export const UNUSED_PASS_MS = 50;
/** An unreadable round's keep after it was stored: a week, far past any window a readable one has. */
export const UNREADABLE_KEEP_MS = 7 * DAY_MS;

/**
 * HOW LONG AN UNUSED ROUND CAN STILL BE ASKED FOR. A census is checked against the rounds its claim names, entered or not, by every seat - also
 * one that is in none of their committees - and a seat that no longer holds one answers "not yet" for every round of that census. An absent
 * claim names seatings of the 24 h before the census, and the census's own rounds run for up to two days after it: 3 days. Where the stall rule
 * runs, a hosting miss proves a stalled node and a day without standing too: seatings of 72 h, a posting a day ahead, the day's attests held
 * 4 days after it (hosting-book.js HOSTING_KEEP_DAYS): the 7 days the stall book keeps its notes. Counted from the round's end + W.
 */
export const UNUSED_KEEP_MS = 3 * DAY_MS;
export const STALL_UNUSED_KEEP_MS = 7 * DAY_MS;

/** When an unused round may go, in ms: its end (roundEndMs, else entry close) + W + the longer of its claim window (a day where none is named) and the keep above. */
export function unusedRoundGoesAt(contract, endMs) {
  const days = contract && contract.rules && Number.isInteger(contract.rules.claimWindowDays) ? contract.rules.claimWindowDays : 1;
  return Number(endMs) + Number(contract.objectionWindowMs) + Math.max(days * DAY_MS, stallsOut(contract) ? STALL_UNUSED_KEEP_MS : UNUSED_KEEP_MS);
}

/**
 * A TABLE'S SEATING STAYS WITH THE ROUNDS IT SEATS (kanban #6563). A table's rounds are seated by its first round, or by the newest check-in at or
 * before them (known-game.js tableAnchorOf, seating-agent.js seatedAt): the certificate, the peers and the presigs of an entered round lie under
 * a round that may have no entry, and without them the seat takes the draw's first seats for the seated ones. So an unused round that seats
 * others waits for the sweep's end: it stays if the sweep met a used later round of its series. It must have been past its time, and a series'
 * longest (a day) more, when the sweep began: every later round was past its own by then, so the sweep saw it used or deleted it. Told by the
 * store alone, not by the game's manifest, which a seat may no longer hold: a series' first round, or a round with a seat_reseats row.
 */
const newSweep = (startMs, whole) => ({ startMs, whole, lastUsed: new Map(), waiting: [] });
const seriesKey = (c) => Buffer.from(c.seriesId).toString('hex');

// AN INDEX OF THE ROUNDS TABLE ITSELF IS NO MARK OF USE (kanban #5867). round_census (store.js, kanban #5836) keeps a row for EVERY round - its
// census root by the rounds rowid - and names the round in a round_id column, so it counted as a marker table: every round was used and none
// was pruned any more, and the sweep's read of it (no index of it leads with round_id) was one query answering a row object for each round the
// seat holds - 966,568 at once on a copy of a seat's store, 7.2 s on the loop; seats at their heap limit died in that call. Its rows stay
// when their round goes and are filtered against rounds by rowid when read (round-census.js, kanban #5831), so it is no committee table
// either: the prune neither reads nor deletes it.
export const ROUND_INDEX_TABLES = Object.freeze(['round_census']);

/** The tables that mark a round used: every table with a round_id column outside the committee, seating and transcript tables and the rounds table's own indexes. */
export function usedMarkerTables(db) {
  const skip = new Set([...COMMITTEE_TABLES, ...TRANSCRIPT_TABLES, ...ROUND_INDEX_TABLES]);
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
    .filter((t) => !skip.has(t) && /^[a-z_0-9]+$/.test(t) && db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'round_id'));
}

// A round id keyed as SQLite compares them: a text id never equals a blob one. A blob's key is its bytes one character each, not its hex
// (kanban #3236, a heap snapshot of a seat: the used ids of a sweep, 83 MB) - one key per byte string either way, half the length, and one
// flat string (a 'b' joined on would be a second string object beside it).
const blobKey = (v) => { const k = Buffer.allocUnsafe(v.byteLength + 1); k[0] = 0x62; k.set(v, 1); return k.latin1Slice(); };
// kanban #5867 (heap snapshot of a 42c seat copy: the used ids of a sweep 70 MB, ~900k ids live; sampled on live seat L3: 70 MB of the
// 156 MB still held after 10 min came from readUsedRoundsSliced, 37.8 MB of it idKey strings): a blob id of 6 bytes or more is keyed by
// a 53-bit hash of all its bytes as one number (two FNV-1a passes: ids that differ in any byte - test ids differ only in their last
// bytes - get different keys but by chance), and the ids of a read are kept in one sorted Float64Array - 8 bytes an id instead of a
// ~50-byte string and its Set entry. Two ids that share a key (~1 in 10^15 a pair): a round is then kept as used one sweep longer, never
// deleted while used - the safe side, as a mark deleted after the read.
const prefixKey = (v) => {
  let a = 0x811c9dc5, b = 0x050c5d1f;
  for (let i = 0; i < v.length; i++) { a = Math.imul(a ^ v[i], 0x01000193); b = Math.imul(b ^ v[i], 0x01000193) ^ (b >>> 15); }
  return (a >>> 0) * 2097152 + ((b >>> 0) & 0x1fffff);
};
export const idKey = (v) => (typeof v === 'string' ? `s${v}` : v instanceof Uint8Array ? (v.byteLength >= 6 ? prefixKey(v) : blobKey(v)) : `o${String(v)}`);
/** A set of idKey keys: the numbers of a read in one sorted array (sealed), later adds and the string keys in a small Set beside it. */
export class UsedIds {
  constructor() { this.pending = []; this.sorted = new Float64Array(0); this.other = new Set(); }
  add(k) {
    if (typeof k === 'number' && this.pending) this.pending.push(k);
    else if (!(typeof k === 'number' && this.#inSorted(k))) this.other.add(k);
    return this;
  }
  /** Ends the read: the numbers added so far go into the sorted array, once each. */
  seal() {
    if (!this.pending) return this;
    const a = Float64Array.from(this.pending).sort(); this.pending = null;
    let n = 0; for (let i = 0; i < a.length; i++) if (i === 0 || a[i] !== a[i - 1]) a[n++] = a[i];
    this.sorted = n === a.length ? a : a.slice(0, n);
    for (const k of this.other) if (typeof k === 'number' && this.#inSorted(k)) this.other.delete(k);
    return this;
  }
  #inSorted(k) { const a = this.sorted; let lo = 0, hi = a.length - 1; while (lo <= hi) { const m = (lo + hi) >>> 1; if (a[m] === k) return true; if (a[m] < k) lo = m + 1; else hi = m - 1; } return false; }
  has(k) { if (this.pending) this.seal(); return (typeof k === 'number' && this.#inSorted(k)) || this.other.has(k); }
  get size() { if (this.pending) this.seal(); return this.sorted.length + this.other.size; }
  *[Symbol.iterator]() { if (this.pending) this.seal(); yield* this.sorted; yield* this.other; }
}
const MARKS = 'arena_round_marks';
/**
 * The TEMP triggers that write each mark made from now on into MARKS, emptied here: the caller reads the tables in full after it. A table whose
 * row marks only under a condition is watched for a change of any column, since a change can make the row a mark.
 */
function watchMarks(db, tables) {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS ${MARKS} (round_id)`);
  for (const t of tables) for (const [name, event] of [['i', 'INSERT'], ['u', MARK_WHEN[t] ? 'UPDATE' : 'UPDATE OF round_id']])
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${MARKS}_${t}_${name} AFTER ${event} ON main.${t} WHEN ${markWhere(t, 'NEW.')} BEGIN INSERT INTO ${MARKS} (round_id) VALUES (NEW.round_id); END`);
  db.exec(`DELETE FROM temp.${MARKS}`);
}
/**
 * THE USED IDS READ ONCE PER SWEEP, NOT ONCE PER PASS (kanban #2859, CDP profile of testnet4 seat 7 2026-11-15: rebuilding them on every
 * 10 s pass of 1,000 rounds - SELECT DISTINCT round_id over every marker table, 200,528 rounds, ~200 passes a sweep - was ~37 % of the
 * seat's CPU). Answers { ids, tables, builtMs } for pruneUnusedRounds({ used }). A MARK ADDED AFTER THIS READ STILL COUNTS: a TEMP
 * trigger on every marker table (insert, and an update of round_id) writes the round id into the temp table arena_round_marks, and each
 * pass folds those into `ids` before it looks at a round - exact whatever the table (rowid or not, a rowid reused), at the cost of one
 * small insert per mark. TEMP: the triggers live on this connection only, and the seat writes its store through this one connection
 * (main.js openStore; workers read only). A table added later is not watched: a pass that finds the marker tables changed reads anew.
 * A mark deleted after the read keeps its round one sweep longer - the safe side.
 */
export function readUsedRounds(db, { nowMs = Date.now() } = {}) {
  const tables = usedMarkerTables(db);
  // the marks folded so far are in what is read now (one synchronous step: nothing writes between)
  watchMarks(db, tables);
  const ids = new UsedIds();
  for (const t of tables) for (const u of db.prepare(`SELECT DISTINCT round_id FROM ${t} WHERE ${markWhere(t)}`).iterate()) ids.add(idKey(u.round_id));
  return { ids: ids.seal(), tables: tables.join(','), builtMs: Number(nowMs) };
}

/** One slice of the sliced read: at most this long on the loop before it is given back. */
export const USED_SLICE_MS = 20;
/** The rows of one marker table read per query in the sliced read. */
export const USED_PAGE = 2000;

/**
 * THE USED IDS READ IN SLICES, THE LOOP GIVEN BACK BETWEEN THEM (kanban #2905, profiled 2026-12-02 on testnet4 seat 7: one readUsedRounds held
 * the loop 13.9 s - head_to_head_decisions alone holds a row for every grid round closed before #3915, 863,304 of the 890,906 ids - and the
 * seats' 2-14 s holds at a round's close cost the 3 s lock-set window: the paid RPS rounds VOID). The same ids as readUsedRounds: the temp
 * triggers are made and the marks emptied first, in one synchronous step, so a mark made while the slices run lands in the marks and is folded
 * in by the next pass. Each marker table is read by round_id where an index leads with it, at most `page` index rows a call (kanban #5961,
 * #5967: the next call starts after the last id read, so no cursor stays open while the loop runs other work and no call walks a table),
 * else in one query (the small tables). `yieldNow` gives the loop back (default setImmediate); `sliceMs` bounds each slice; `page` caps the
 * rows of one call. Answers the same
 * { ids, tables, builtMs } as readUsedRounds.
 */
export async function readUsedRoundsSliced(db, { nowMs = Date.now(), sliceMs = USED_SLICE_MS, page = USED_PAGE,
  yieldNow = () => new Promise((r) => setImmediate(r)), clock = () => performance.now() } = {}) {
  const tables = usedMarkerTables(db);
  watchMarks(db, tables);
  const ids = new UsedIds();
  let started = clock();
  const breathe = async () => { if (clock() - started >= sliceMs) { await yieldNow(); started = clock(); } };
  for (const t of tables) {
    // A CONDITION IS ANSWERED PER ROW, NEVER FILTERED IN SQL (kanban #6563): with 860,000 rows that mark nothing, a `WHERE` with a LIMIT would walk
    // them all in one call. In rowid order, so each page reads the table once, in its own order.
    if (MARK_WHEN[t]) {
      const rows = db.prepare(`SELECT round_id, ${markWhere(t)} AS marks, rowid AS n FROM ${t} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
      for (let after = 0, got; ; after = got[got.length - 1].n) {
        got = rows.all(after, page);
        for (const u of got) if (u.marks) ids.add(idKey(u.round_id));
        await breathe();
        if (got.length < page) break;
      }
      continue;
    }
    const led = db.prepare(`PRAGMA index_list(${t})`).all()
      .some((i) => { const cols = db.prepare(`PRAGMA index_info(${JSON.stringify(i.name)})`).all(); return cols.length && cols.sort((a, b) => a.seqno - b.seqno)[0].name === 'round_id'; });
    if (!led) {
      // kanban #5867: row by row, never one array of every row - no await inside, so the cursor is done before the loop is given back
      for (const u of db.prepare(`SELECT DISTINCT round_id FROM ${t} WHERE ${markWhere(t)}`).iterate()) ids.add(idKey(u.round_id));
      await breathe();
      continue;
    }
    // AT MOST `page` INDEX ROWS A CALL, A SEEK PAST EACH LAST ID (kanban #5961, #5967). #5961 (live 2026-12-20: each seat's loop frozen
    // 33-73 s about every 10 min in pread64): a page of DISTINCT ids walks every row of every round in it - market_reported holds 7-11M rows
    // for ~322 rounds, so one page was the whole covering index (1+ GB) in one call. Its fix, one LIMIT 1 seek per id, made every indexed
    // table one query per id (#5967, live after the 42h roll: the seats unresponsive 1-4 min in every 10, bunched holds ~190/h on one seat
    // from 10-22/h; measured on a seat store copy: ~1.1M queries a read, head_to_head_decisions alone 925,065, 7.2 s against 2.1 s).
    // Now each call answers at most `page` rows of the index in order, not DISTINCT - a table of one row per id gives `page` ids a call as
    // before, a table of many rows per id at most `page` of them - and the next call starts after the last id read, one seek past the rest
    // of its rows. The same ids: a NULL id is asked for on its own (it sorts first and no `>` reaches it), the rest in SQLite's own order.
    const nulls = db.prepare(`SELECT round_id FROM ${t} WHERE round_id IS NULL AND ${markWhere(t)} LIMIT 1`);
    const first = db.prepare(`SELECT round_id FROM ${t} WHERE round_id IS NOT NULL AND ${markWhere(t)} ORDER BY round_id LIMIT ?`);
    const next = db.prepare(`SELECT round_id FROM ${t} WHERE round_id > ? AND ${markWhere(t)} ORDER BY round_id LIMIT ?`);
    if (nulls.all().length) ids.add(idKey(null));
    await breathe();
    let rows = first.all(page);
    while (rows.length) {
      let lastKey;
      for (const u of rows) { const k = idKey(u.round_id); if (k !== lastKey) { lastKey = k; ids.add(k); } }
      const last = rows[rows.length - 1].round_id;
      if (rows.length < page) break;
      await breathe();
      rows = next.all(last, page);
    }
    await breathe();
  }
  return { ids: ids.seal(), tables: tables.join(','), builtMs: Number(nowMs) };
}

/**
 * One pass over at most `batch` rounds after rowid `afterRowid`: the unused ones past their time are deleted with their committee
 * and seating rows. `goesAt(row)` answers a rounds row's time (default: its contract's). It stops early once `maxMs` have gone by, after at
 * least one round. `sweep`: what the pass before answered, null at a sweep's start; a pass from the middle without it keeps every round that
 * seats a table. Answers { deleted, rows, looked, lastRowid, done, sweep } - done when the pass reached the table's end and nothing waits; the
 * next pass starts from 0 again.
 */
// `contractOf(round_id)`: the seat's decoded contract (Round.contractOf, kept while the round is open - kanban #742), or null where it
// does not parse; unnamed, each row's contract is decoded here.
export function pruneUnusedRounds({ db, nowMs = Date.now(), afterRowid = 0, batch = UNUSED_BATCH, goesAt = null, contractOf = null, used = null, onDeleted = () => {},
  maxMs = Infinity, clock = () => performance.now(), sweep = null }) {
  // A CONTRACT THIS SEAT CANNOT READ (measured on test host seat 1: its oldest 3,000 rounds, stored 2026-09-28, all fail with "custody
  // byte 94 is not a custody of this network" - an older format) can be neither served nor settled by it: it goes UNREADABLE_KEEP_MS
  // after it was stored, still only when nothing marks it used
  const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const checkIn = present.has('seat_reseats') ? db.prepare('SELECT 1 AS x FROM seat_reseats WHERE round_id = ? LIMIT 1') : null;
  const state = sweep || newSweep(nowMs, afterRowid === 0);
  const decoded = (row) => { try { return decodeRoundContract(new Uint8Array(row.contract)); } catch { return null; } };
  const read = (row) => { if (!contractOf) return decoded(row); try { return contractOf(row.round_id); } catch { return null; } };
  /** May this unused round go now? One that seats others is put with the waiting instead. */
  const goesNow = (row) => {
    if (goesAt) return nowMs >= goesAt(row);
    const c = read(row);
    if (!c) return nowMs >= Number(row.opened_ms) + UNREADABLE_KEEP_MS;
    let end; try { end = Number(roundEndMs(c)); } catch { end = Number(c.entryCloseMs); }
    const goes = unusedRoundGoesAt(c, end);
    if (!(nowMs >= goes)) return false;
    if (!c.seriesId || !(c.roundIndex === 0 || (checkIn && checkIn.get(row.round_id)))) return true;
    if (state.startMs >= goes + Number(SERIES_MAX_MS)) state.waiting.push({ roundId: row.round_id, series: seriesKey(c), index: c.roundIndex });
    return false;
  };
  // THE USED IDS READ AT MOST ONCE PER PASS (kanban #705, profiled on test host seat 4 2026-10-26 12:55Z: 90 % of its loop, the seat silent
  // for minutes): a lookup per round and marker table was a full scan of each of the 17 tables without a round_id index - 17,000 scans
  // a pass. And not even that where the caller keeps them (`used` from readUsedRounds, kanban #2859): the marks made since are folded in.
  if (present.has('pocket_rounds')) db.prepare('DELETE FROM pocket_rounds WHERE until_ms <= ?').run(nowMs);   // kanban #6149: a mark whose claims are over
  let kept = used;
  if (!kept || kept.tables !== usedMarkerTables(db).join(',')) kept = readUsedRounds(db);
  else for (const m of db.prepare(`SELECT round_id FROM temp.${MARKS}`).iterate()) kept.ids.add(idKey(m.round_id));
  if (kept === used) db.exec(`DELETE FROM temp.${MARKS}`);
  const usedIds = kept.ids;
  const dels = [...COMMITTEE_TABLES.filter((t) => t !== 'rounds' && present.has(t)), ...TRANSCRIPT_TABLES.filter((t) => present.has(t)), 'rounds']
    .map((t) => db.prepare(`DELETE FROM ${t} WHERE round_id = ?`));
  // a row that is no mark goes with its round (kanban #4671, #6563), after the rounds row: store.js market_states_terminal_delete lets a deadline
  // VOID go only then
  for (const t of Object.keys(MARK_WHEN)) if (present.has(t)) dels.push(db.prepare(`DELETE FROM ${t} WHERE round_id = ? AND NOT (${markWhere(t)})`));
  const rowsOf = db.prepare('SELECT rowid, round_id, contract, opened_ms FROM rounds WHERE rowid > ? ORDER BY rowid LIMIT ?').all(afterRowid, batch);
  let deleted = 0, rows = 0, looked = 0, lastRowid = afterRowid;
  const started = clock();   // the rounds' own time: a slow read above does not leave the pass one round
  const late = () => looked + deleted > 0 && clock() - started >= maxMs;
  const remove = (rid) => { for (const d of dels) rows += Number(d.run(rid).changes); deleted += 1; onDeleted(rid); };
  let ended = false;
  db.exec('BEGIN');
  try {
    for (const r of rowsOf) {
      if (late()) break;
      lastRowid = r.rowid; looked += 1;
      // a used round is kept whatever its time; its series is noted for the round that seats it
      if (usedIds.has(idKey(r.round_id))) {
        const c = goesAt ? null : decoded(r);
        if (c && c.seriesId) state.lastUsed.set(seriesKey(c), Math.max(c.roundIndex, state.lastUsed.get(seriesKey(c)) ?? 0));
        continue;
      }
      let now; try { now = goesNow(r); } catch { continue; }
      if (now) remove(r.round_id);
    }
    ended = looked === rowsOf.length && looked < batch;
    while (ended && state.waiting.length && !late()) {
      const w = state.waiting.pop();
      if (state.whole && !usedIds.has(idKey(w.roundId)) && !(state.lastUsed.get(w.series) > w.index)) remove(w.roundId);
    }
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* none open */ } throw e; }
  return { deleted, rows, looked, lastRowid, done: ended && !state.waiting.length, used: kept, sweep: state };
}
