// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE KEPT CENSUSES PAST THEIR TIME DELETED WITHOUT READING THE ONES THAT STAY (kanban #6104).
 *
 * census_kept is (key TEXT PRIMARY KEY, body, kept_ms): a census body is ~430 KB, about 105 overflow pages, and kept_ms lies BEHIND it. A
 * `DELETE ... WHERE key LIKE 'chain:%' AND kept_ms < ?` therefore walks the whole body of every kept row to learn its age. Three days of
 * testnet4 are ~1,240 rows, 506 MB; it ran after every census derived, three to five times at one new block, each in one
 * synchronous call.
 *
 * Here the rows are found in the index of the key alone (it holds the key and the rowid, no body), oldest first: every write of this table is an
 * INSERT OR REPLACE, which gives the row a new rowid above all others, so the order of the rowids is the order in which the rows were kept.
 * From the oldest on, a row's own kept_ms is read and the row deleted, up to the first one that stays: what is read is what goes, and one row.
 *
 * No row goes before its time (its own kept_ms is asked). A row kept under a clock that was ahead (kept_ms after now) is passed over, not the
 * end of the search, so it holds back none behind it. A row that goes a pass late answers nothing wrong: it is asked by its key, which names the block.
 */
/** At most this many rows go in one pass: a seat that was down for days deletes its backlog over the next censuses, not in one hold. */
export const CENSUS_PRUNE_MOST = 32;

/** Deletes the rows of census_kept whose key begins with `prefix` ('chain:') and that were kept before `beforeMs`. Answers how many went. */
export function pruneCensusKept(db, prefix, beforeMs, { most = CENSUS_PRUNE_MOST, nowMs = Date.now() } = {}) {
  // the first key behind every key of that prefix: a range the key's index answers (a LIKE is no range on it)
  const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
  const oldest = db.prepare('SELECT rowid AS id FROM census_kept WHERE key >= ? AND key < ? ORDER BY rowid LIMIT ?').all(prefix, end, most);
  const keptAt = db.prepare('SELECT kept_ms FROM census_kept WHERE rowid = ?'), drop = db.prepare('DELETE FROM census_kept WHERE rowid = ?');
  let gone = 0;
  for (const { id } of oldest) {
    const at = Number(keptAt.get(id).kept_ms);
    if (at > nowMs) continue;
    if (!(at < beforeMs)) break;
    gone += Number(drop.run(id).changes);
  }
  return gone;
}
