// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// WHAT A GET /rounds LISTING IS MADE OF, AS ONE MARK (kanban #782, #826, #3919), WITHOUT COUNTING THE STORE (kanban #5244).
//
// A kept listing is built again once the mark moves: a round, entry, seating certificate or signer-node row written, a round closed
// (a close rewrites its row, it adds none), or a listed row signed again. The mark counted the closed rounds and the seating
// certificates - SELECT COUNT(*) over every round a seat ever held: measured on a live seat (#5233 profile, 2026-12-17) 80-90 ms a
// read over ~0.9 M rounds, 3 % of the busy main thread, at most once a second.
//
// The same events, read without a count:
// - a close: the round store's close counter (Round#closeSeq), moved by Round#close, the one writer of closed_ms;
// - a round row deleted: the unused-round prune's tally (server.js unusedPass), the one deleter of rounds rows - and of the seating
//   certificates, which go only with their round;
// - a seating certificate written: its table's newest rowid (INSERT OR IGNORE only; a row is never replaced).
// So the mark moves whenever the counted one moved (and on a prune pass that deleted only open rounds, which the count did not see: one
// listing built again, never one kept too long). The newest rowids are an index lookup each.
//
// `closes`, `pruned`, `resigned`: functions answering those counters now. `keepMs`: how long one read is answered again (1 s, as before).
export function listingMarkOf({ db, closes = () => 0, pruned = () => 0, resigned = () => 0, keepMs = 1000, now = () => Date.now() }) {
  let kept = null, sql = null;
  return () => {
    const t = now();
    if (!kept || t - kept.at >= keepMs) {
      let mark;
      try {
        // prepared on the first ask: seat_certs is the seating agent's table, made when it starts
        sql = sql || db.prepare(`SELECT (SELECT MAX(rowid) FROM rounds) AS r, (SELECT MAX(rowid) FROM entries) AS e,
          (SELECT MAX(rowid) FROM seat_certs) AS s, (SELECT MAX(rowid) FROM signer_nodes) AS n`);
        // AND THE SIGNER NODES WRITTEN (kanban #826): a round posted ahead is assigned at its beacon and no row of it is new
        const m = sql.get();
        mark = `${m.r}:${m.e}:${closes()}/${pruned()}:${m.s}:${m.n}`;
      } catch { mark = String(t); }
      kept = { at: t, mark };
    }
    return `${kept.mark}:${resigned()}`;
  };
}
