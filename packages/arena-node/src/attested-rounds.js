// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUNDS THE ATTESTED SWEEP WALKS (attested-sweep.js): every round holding an attestation, and every market on a game holding a
// source result that pays an outcome - not one held VOID: nothing of it is settled, every stake comes back by the return door on the
// seat's own record - less the rounds settled for good. The list is kept between sweeps; reading and sorting out every row of both
// tables every 5 s was 27 ms a sweep at 10,000 rounds.
//
// A ROUND MISSING HERE IS A WINNER WHO WAITS FOR EVER, so no writer has to tell the list anything:
//   - a row inserted, deleted or changed over this connection, by whatever statement, marks its round (TEMP triggers, as
//     transcript-prune.js readUsedRounds), and a marked round is looked up in the store again;
//   - a commit of any other connection (PRAGMA data_version) reads everything again;
//   - inside a transaction everything is read, and again after it: a rollback takes its marks back and gives their numbers out again;
//   - and every REREAD_MS everything is read again, whatever happened.
import { GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

export const REREAD_MS = 600000;
const MARKS = 'arena_attested_marks';
const TABLES = ['outcome_attestations', 'game_outcomes'];

export class AttestedRounds {
  #db; #clock; #sql = null; #marks = null; #done = new Set(); #held = new Map(); #open = []; #resort = false; #left = false;
  #mark = 0; #version = null; #readAt = 0;

  constructor(db, { clock = () => performance.now() } = {}) { this.#db = db; this.#clock = clock; }

  /**
   * The rounds to walk now, sorted by id: { open: [{ rid, k }], keys: has(k), left: whether a round left the list since the last call }.
   * One synchronous step; `open` is not changed by a later call or by done().
   */
  next() {
    const inside = this.#db.isTransaction;
    if (!this.#sql) this.#prepare();
    // never first inside a transaction: a rollback would take the triggers away again, and nothing would make them a second time
    if (!this.#marks && !inside) this.#watch();
    const version = inside ? null : this.#sql.version.get().data_version;
    if (version === null || version !== this.#version || this.#clock() - this.#readAt >= REREAD_MS) this.#readAll(version);
    else this.#readMarked();
    if (this.#resort) { this.#open = [...this.#held.values()].sort((a, b) => (a.k < b.k ? -1 : 1)); this.#resort = false; }
    const left = this.#left;
    this.#left = false;
    return { open: this.#open, keys: this.#held, left };
  }

  /** A round taken as settled is not: it is listed again if the store still names it. */
  again(k) { this.#done.delete(k); this.reread(); }

  /** The round is settled for good: it is not listed again. */
  done(k) { this.#done.add(k); this.#drop(k); }

  /** The next call reads everything again. */
  reread() { this.#version = null; }

  #drop(k) { if (this.#held.delete(k)) this.#left = this.#resort = true; }

  #prepare() {
    const db = this.#db;
    this.#sql = {
      version: db.prepare('PRAGMA data_version'),
      all: db.prepare(`SELECT round_id FROM outcome_attestations UNION SELECT round_id FROM game_outcomes WHERE outcome <> ${GAME_MARKET_REFUND}`),
      holds: db.prepare(`SELECT EXISTS (SELECT 1 FROM outcome_attestations WHERE round_id = ?1) OR EXISTS (SELECT 1 FROM game_outcomes WHERE round_id = ?1 AND outcome <> ${GAME_MARKET_REFUND}) AS yes`),
    };
  }

  #watch() {
    const db = this.#db;
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS ${MARKS} (round_id)`);
    for (const t of TABLES) {
      const on = (name, event, row) => db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${MARKS}_${t}_${name} AFTER ${event} ON main.${t} BEGIN INSERT INTO ${MARKS} (round_id) VALUES (${row}.round_id); END`);
      on('in', 'INSERT', 'NEW'); on('out', 'DELETE', 'OLD'); on('to', 'UPDATE OF round_id, outcome', 'NEW'); on('from', 'UPDATE OF round_id', 'OLD');
    }
    this.#marks = {
      // the marks are never deleted: a second list on this connection reads them too
      after: db.prepare(`SELECT rowid AS at, round_id FROM temp.${MARKS} WHERE rowid > ? ORDER BY rowid`),
      last: db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS at FROM temp.${MARKS}`),
    };
  }

  #readAll(version) {
    this.#mark = this.#marks ? this.#marks.last.get().at : 0;
    const held = new Map();
    for (const { round_id: id } of this.#sql.all.iterate()) {
      const rid = new Uint8Array(id), k = toHex(rid);
      if (!this.#done.has(k)) held.set(k, { rid, k });
    }
    for (const k of this.#held.keys()) if (!held.has(k)) { this.#left = true; break; }
    this.#held = held; this.#resort = true; this.#version = version; this.#readAt = this.#clock();
  }

  #readMarked() {
    for (const { at, round_id: id } of this.#marks.after.all(this.#mark)) {
      const rid = new Uint8Array(id), k = toHex(rid);
      if (!this.#done.has(k)) {
        if (!this.#sql.holds.get(id).yes) this.#drop(k);
        else if (!this.#held.has(k)) { this.#held.set(k, { rid, k }); this.#resort = true; }
      }
      this.#mark = at;
    }
  }
}
