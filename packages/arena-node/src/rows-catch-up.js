// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PASS THAT FOLLOWS A TABLE BY ROWID, CAUGHT UP OFF THE SEAT'S THREAD (kanban #4784, measured 2026-12-14 on seat 1 (the seat host)'s restart): the
// head-to-head auditor's and the drawn attestor's passes read every row new since their last rowid - at a start that is every row in their
// window, the whole rounds table for the drawn attestor (40 days), one .all() each: 30-60 s of a cold store's disk in one turn of the loop,
// while /identity and every peer's ask waited and the accept queue filled. Now the rows a start owes are read one page a turn, the loop free
// between pages, and once caught up each step reads only the rows new since the last one, as before.

/**
 * `page()` reads the next page and answers true while more rows may follow. `step()` is the pass's own read: caught up, it reads every page
 * there is now (in its turn, as the pass always did). The first step reads one page in its turn - a table that fits one page is caught up
 * there, as before - and with more to read starts the catch-up, which reads one page a turn, and answers false so the pass works with
 * what it holds so far.
 */
export function rowsCatchUp(page) {
  let caught = false, running = null;
  return {
    step() {
      if (caught) { while (page()) { /* the next page */ } return true; }
      if (!running) {
        if (!page()) { caught = true; return true; }
        running = (async () => {
          await new Promise((r) => setImmediate(r));
          try { while (page()) await new Promise((r) => setImmediate(r)); } finally { caught = true; }
        })();
        running.catch(() => { /* the next step reads on from where this one stopped */ });
      }
      return false;
    },
    get caughtUp() { return caught; },
    /** The catch-up started by the first step (null before it). */
    get running() { return running; },
  };
}

/** The rows a pass that follows the rounds table reads per statement (kanban #5102: one constant for the seating index and the due passes). */
export const ROUNDS_PAGE = 1024;
/** Each page a roundsFollower reads is told to `onPage(name, rows)` when set (kanban #5107: a test counts a pass's pages by its name, not by its SQL). */
export const pageReads = { onPage: null };

/**
 * A PASS THAT FOLLOWS THE ROUNDS TABLE BY ROWID (kanban #5102): the cursor and the page read in one place, not one hand copy per pass. `columns` are
 * read beside the rowid (as `n`); `where` an extra condition on the page (`+opened_ms`: SQLite stays on the rowid order) with `params()`; `from()`
 * the rowid to read after, asked at the first page; `onRows(rows)` takes each page. -> `page()`, rowsCatchUp's: reads the next page and answers
 * whether more rows may follow.
 */
export function roundsFollower(db, { name, columns, where = '', params = () => [], from = () => 0, page = ROUNDS_PAGE, onRows }) {
  const sql = `SELECT rowid AS n, ${columns} FROM rounds WHERE rowid > ?${where ? ` AND ${where}` : ''} ORDER BY rowid LIMIT ?`;
  let after = null;
  return () => {
    if (after === null) after = from();
    const rows = db.prepare(sql).all(after, ...params(), page);
    if (rows.length) after = Math.max(after, rows[rows.length - 1].n);
    if (pageReads.onPage) pageReads.onPage(name, rows);
    onRows(rows);
    return rows.length === page;
  };
}

// the first one among the table's first rows; stops at it
const AMONG_FIRST_ROWS = 'SELECT n FROM (SELECT rowid AS n, opened_ms FROM rounds ORDER BY rowid LIMIT ?) WHERE opened_ms > ? ORDER BY n LIMIT 1';
// `+rowid`: from the rounds_by_opened index alone. A bare MIN(rowid) walks the table from its first row up to the answer (kanban #5530)
const BY_OPENED_INDEX = 'SELECT MIN(+rowid) AS n FROM rounds WHERE opened_ms > ?';

/**
 * The rowid to read after, for a table followed from the rows opened after `openedAfterMs` (kanban #4784): every row with a lower rowid was
 * opened before it, so none of them is read. A page of rows from the table's start first: where the answer is among them - a window as long
 * as the history - it costs less than the index's whole range (kanban #5530).
 */
export function firstRowidOpenedAfter(db, openedAfterMs) {
  try {
    const r = db.prepare(AMONG_FIRST_ROWS).get(ROUNDS_PAGE, openedAfterMs) ?? db.prepare(BY_OPENED_INDEX).get(openedAfterMs);
    if (r && r.n !== null && r.n !== undefined) return Math.max(0, Number(r.n) - 1);
    // none opened after it: from the last row on
    const m = db.prepare('SELECT MAX(rowid) AS n FROM rounds').get();
    return m && m.n !== null && m.n !== undefined ? Number(m.n) : 0;
  } catch { return 0; }
}
