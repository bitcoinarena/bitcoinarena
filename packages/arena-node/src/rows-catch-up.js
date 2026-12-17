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

/**
 * The rowid to read after, for a table followed from the rows opened after `openedAfterMs` (kanban #4784): every row with a lower rowid was
 * opened before it, so none of them is read. One read of the rounds_by_opened index - no row of the table itself.
 */
export function firstRowidOpenedAfter(db, openedAfterMs) {
  try {
    const r = db.prepare('SELECT MIN(rowid) AS n FROM rounds WHERE opened_ms > ?').get(openedAfterMs);
    if (r && r.n !== null && r.n !== undefined) return Math.max(0, Number(r.n) - 1);
    // none opened after it: from the last row on
    const m = db.prepare('SELECT MAX(rowid) AS n FROM rounds').get();
    return m && m.n !== null && m.n !== undefined ? Number(m.n) : 0;
  } catch { return 0; }
}
