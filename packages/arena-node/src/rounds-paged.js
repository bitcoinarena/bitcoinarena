// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3904: THE ROUNDS AFTER A ROWID, A PAGE AT A TIME. One .all() over the rounds table held every contract at once (869,467 rows,
// 858 MB of BLOBs on a copy of a testnet4 seat) and glibc kept that heap for good. `cols` are the columns asked; the rows come in rowid
// order, ROUNDS_PAGE per statement, each page a new statement run (no read held open between pages).
export const ROUNDS_PAGE = 1024;
export function* roundsAfter(db, cols, after, { page = ROUNDS_PAGE } = {}) {
  let at = Number(after) || 0;
  for (;;) {
    const rows = db.prepare(`SELECT rowid AS rowid_3904, ${cols} FROM rounds WHERE rowid > ? ORDER BY rowid LIMIT ?`).all(at, page);
    for (const r of rows) { at = Number(r.rowid_3904); yield r; }
    if (rows.length < page) return;
  }
}

// A ROUND'S START AND ENTRY CLOSE WITHOUT DECODING IT (kanban #5527, measured on an isolated copy of a testnet4 seat, every allocation sampled for
// the first 10 min of a start: 129 GB allocated, 83 GB of it inside decodeRoundContract - the seating index and the heartbeat index each decoded
// all ~960,000 stored contracts at every start to keep the few hundred not yet started, ~29 GB each, and the heap grew to ~1.3 GB under it).
// A RoundContract opens with type (1 byte), version (2), network id, game id, config hash and core hash (4 x 32), then start_time_ms and
// entry_close_ms (u64 big-endian each): bytes 131-146, read in SQL as one 16-byte BLOB, so a round long past is skipped before its contract
// is even read from the store.
export const TIMES_COLUMN = 'substr(contract, 132, 16) AS times_5527';
/** { startTimeMs, entryCloseMs } (bigint) from TIMES_COLUMN's bytes; null for anything shorter (then the contract is decoded as before). */
export function timesOf(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, 16);
  return { startTimeMs: v.getBigUint64(0), entryCloseMs: v.getBigUint64(8) };
}
/** One stored contract's bytes by rowid; null for none. */
export function contractAtRow(db, rowid) {
  const r = db.prepare('SELECT contract FROM rounds WHERE rowid = ?').get(rowid);
  return r && r.contract ? new Uint8Array(r.contract) : null;
}
