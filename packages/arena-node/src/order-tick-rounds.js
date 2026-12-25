// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { toHex } from '../../arena-protocol/src/hash.js';

/**
 * THE ROUNDS WITH AN ORDER OR BOOK EVENT THAT THE ORDER-BATCH TICK LOOKS AT. After the first look only the rows added since the last one
 * are read: a DISTINCT over both tables after each new row grew with every order ever placed. `look(waiting, at)` answers the rounds as
 * { rid, hex } in round id order, then the waiting ones (hex -> rid) that have no row here. `letGo(hex, at)` drops a round the tick is done
 * with at that time; a batch of it waiting for a certificate brings it back, and a clock set back before that time every round.
 */
export function orderTickRounds(db) {
  const tables = [['market_orders', 'order_id'], ['market_book_events', 'event_id']].map(([table, key]) => ({
    rounds: db.prepare(`SELECT DISTINCT round_id FROM ${table}`),
    last: db.prepare(`SELECT rowid AS n, ${key} AS id FROM ${table} ORDER BY rowid DESC LIMIT 1`),
    since: db.prepare(`SELECT rowid AS n, ${key} AS id, round_id FROM ${table} WHERE rowid >= ? ORDER BY rowid`),
    n: 0, id: null }));
  const open = new Map(), gone = new Set();
  let goneAt = -Infinity, sorted = [], changed = false, started = false;
  const add = (hex, rid) => { open.set(hex, { rid, hex }); changed = true; };
  const addRow = (r) => { const rid = new Uint8Array(r.round_id), hex = toHex(rid); if (!open.has(hex) && !gone.has(hex)) add(hex, rid); };
  const readAll = () => {
    started = false;   // a read that throws on the way leaves half a list: the next look reads whole again
    open.clear(); gone.clear(); goneAt = -Infinity; changed = true;
    for (const t of tables) {
      for (const r of t.rounds.iterate()) addRow(r);
      const last = t.last.get();
      t.n = last ? Number(last.n) : 0; t.id = last ? last.id : null;
    }
    started = true;
  };
  // each read starts AT the last row read: that row gone, or another at its rowid, means rows were deleted and their rowids may be given
  // out again - false, and both tables are read whole
  const readNew = () => tables.every((t) => {
    const from = t.n;
    let joined = from === 0;
    for (const r of t.since.iterate(from)) {
      if (!joined) {
        if (Number(r.n) !== from || r.id !== t.id) return false;
        joined = true;
        continue;
      }
      t.n = Number(r.n); t.id = r.id;
      addRow(r);
    }
    return joined;
  });
  return {
    look(waiting, at) {
      if (!started || at < goneAt || !readNew()) readAll();
      for (const [hex, rid] of waiting) if (gone.delete(hex)) add(hex, rid);
      if (changed) { sorted = [...open.values()].sort((a, b) => (a.hex < b.hex ? -1 : 1)); changed = false; }
      return [...sorted, ...[...waiting].filter(([hex]) => !open.has(hex)).map(([hex, rid]) => ({ rid, hex }))];
    },
    letGo(hex, at) { if (open.delete(hex)) { gone.add(hex); goneAt = Math.max(goneAt, at); changed = true; } },
  };
}
