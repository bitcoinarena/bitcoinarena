// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND'S CENSUS ROOT, READ ONCE (kanban #5836). The stall book asks for the rounds naming one census root (stall-book.js dutyRoundOf); it
// decoded every stored contract for that at its first census posting, 7.3-8.7 s on the event loop at a seat's 926k rounds. The tables
// round_census and round_census_fill (store.js) keep each round's root, census height and version by the rounds rowid: a new round's row is
// written with it (round.js), the rounds from before by fillRoundCensus - a page at a time after start, never at start (#5530), and all that is
// left at once when the book asks before the steps are done.
//
// NO DECODE HERE: a RoundContract's version, census height and census root sit at fixed places in every version this build speaks (type 1
// byte, version 2, four ids of 32, three u64, custody 1, federation id 32, two u32, remainder 1, donation set id 32, then census_height u32,
// census_confirmations u32, census_root 32 - contracts.js decodeRoundContract), read in SQL as BLOBs, as rounds-paged.js reads a round's times
// (#5527). A contract that does not parse gets a row too; the book decodes the one round it names (stall-book.js) and passes over one that
// does not parse or does not name that root, as the decode-everything index before it never held one.
import { speaksVersion } from '../../arena-protocol/src/constants.js';
import { transact } from './store.js';
import { timed } from './slow.js';

/** The row's columns from a rounds row, in SQL (1-based substr): root, height (u32 BE), version (u16 BE). */
const COLUMNS = 'substr(contract, 238, 32), rowid, round_id, substr(contract, 230, 4), substr(contract, 2, 2)';
const hasTables = new WeakMap();
const tablesIn = (db) => {
  let v = hasTables.get(db);
  if (v === undefined) {
    v = !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'round_census_fill'").get();
    hasTables.set(db, v);
  }
  return v;
};
const beOf = (b, len) => {
  if (!(b instanceof Uint8Array) || b.length !== len) return -1;
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[i];
  return v;
};

/** Every rounds rowid up to this one has its round_census row (0 for none). */
export function censusDoneTo(db) {
  if (!tablesIn(db)) return 0;
  const r = db.prepare('SELECT done_to FROM round_census_fill WHERE k = 0').get();
  return r ? Number(r.done_to) : 0;
}

/**
 * The row of the round just written at rowid `n` (round.js open), replacing any row already at `n`. A store without the tables (a test's own
 * db) is left as it is.
 */
export function indexRoundCensus(db, n) {
  if (!tablesIn(db) || !(Number(n) > 0)) return;
  const id = Number(n);
  transact(db, () => {
    db.prepare('DELETE FROM round_census WHERE n = ?').run(id);
    db.prepare(`INSERT INTO round_census (root, n, round_id, height, version) SELECT ${COLUMNS} FROM rounds WHERE rowid = ?`).run(id);
  });
}

/**
 * Up to `rows` rounds past done_to get their rows, one statement in one transaction; a round with its row already keeps it. Answers
 * { looked, doneTo, more } - `more` while rounds past done_to may be left.
 */
export function fillRoundCensus(db, { rows = 2000 } = {}) {
  if (!tablesIn(db)) return { looked: 0, doneTo: 0, more: false };
  const from = censusDoneTo(db);
  const page = db.prepare('SELECT count(*) AS looked, max(n) AS last FROM (SELECT rowid AS n FROM rounds WHERE rowid > ? ORDER BY rowid LIMIT ?)').get(from, rows);
  const looked = Number(page.looked);
  if (!looked) return { looked: 0, doneTo: from, more: false };
  const last = Number(page.last);
  transact(db, () => {
    db.prepare(`INSERT OR IGNORE INTO round_census (root, n, round_id, height, version) SELECT ${COLUMNS} FROM rounds WHERE rowid > ? AND rowid <= ?`).run(from, last);
    db.prepare('INSERT INTO round_census_fill (k, done_to) VALUES (0, ?) ON CONFLICT (k) DO UPDATE SET done_to = excluded.done_to').run(last);
  });
  return { looked, doneTo: last, more: looked === rows };
}

/** All that is left, now (the book's fallback when it asks before the steps are done). Answers the rounds looked at. */
export function fillRoundCensusAll(db, { rows = 50000 } = {}) {
  let looked = 0;
  for (;;) { const s = fillRoundCensus(db, { rows }); looked += s.looked; if (!s.more) return looked; }
}

/**
 * THE STEPS AFTER START: `rows` rounds every `everyMs` while rounds are left (2,000 a step: 31-33 ms median on a 926k-round store), then a look every `idleMs` for rounds written by a build without
 * this index. The first step waits `afterMs`; none runs once `live()` answers false (the seat shutting down). Answers stop().
 */
export function startRoundCensusFill(db, { rows = 2000, everyMs = 100, idleMs = 60000, afterMs = 30000, live = () => true, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let t = null, stopped = false, total = 0;
  const step = () => {
    if (stopped || !live()) return;
    let s;
    try { s = timed('round census step', () => fillRoundCensus(db, { rows })); } catch (e) { log(`[round-census] ${e.message}`); s = { more: false, looked: 0 }; }
    total += s.looked;
    if (!s.more && total) { log(`[round-census] ${total} round(s) indexed by census root, up to rowid ${s.doneTo}`); total = 0; }
    arm(s.more ? everyMs : idleMs);
  };
  const arm = (ms) => { t = setTimer(step, ms); if (t && t.unref) t.unref(); };
  arm(afterMs);
  return () => { stopped = true; if (t) clearTimer(t); };
}

/**
 * The rounds whose stored contract names census root `rootHex` at its place, from rowid `after` on, in rowid order: [{ n, round_id, height }].
 * Pruned rows may stay in round_census (kanban #5831), so each row is checked against rounds by rowid and round_id. A round of a version this
 * build does not speak is left out. Whether the contract parses is the caller's to ask (stall-book.js).
 */
export function roundsOfRoot(db, rootHex, after = 0) {
  const out = [];
  if (!tablesIn(db)) return out;
  for (const r of db.prepare('SELECT c.n, c.round_id, c.height, c.version FROM round_census c JOIN rounds r ON r.rowid = c.n AND r.round_id = c.round_id WHERE c.root = ? AND c.n > ? ORDER BY c.n').iterate(Buffer.from(String(rootHex), 'hex'), Number(after) || 0)) {
    const height = beOf(r.height, 4);
    if (height < 0 || !speaksVersion(beOf(r.version, 2))) continue;
    out.push({ n: Number(r.n), round_id: r.round_id, height });
  }
  return out;
}
