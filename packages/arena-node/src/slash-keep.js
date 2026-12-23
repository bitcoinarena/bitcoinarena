// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS OF A SLASH, AND UNTIL WHEN (kanban #6134; the table "What a seat keeps" of spec/tla/slash-close/DESIGN.md). `keptUntil` is the one place that says it, a function for
// each kind over what the chain says of the round's bonds; what drops a record asks it: the sweep below, and transcript-prune.js for the proofs and transcripts the store holds beside
// other rounds'. A bond this seat cannot read keeps all of its round: a record goes only on what was read, 6 blocks deep, and a reorg that opens an escrow again keeps its round again.
//
// The census key and the holders' shares are not here: every node must read the same of them, also one that has no row of that slash (arena-protocol census-key-held.js).
import { roundlessRoundId } from '../../arena-protocol/src/liquidation-escrow.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const KEPT_AFTER_SPENT_SEC = 31 * 86400;
/**
 * `round`: the rows of one round's bonds, each `closed` (nothing more is proven for its escrow: the closing is on the chain, or its table held nothing back) and `emptied` (nothing is left
 * in its escrow, or it has none). `closing`: its closing is on the chain. `start`: one of them, `spentSec` the median time of the block that spent its hold, null while none did.
 */
export const keptUntil = Object.freeze({
  /** The start row and its fraud proof. */
  start: (start, round, tipSec) => round.some((h) => !h.emptied) || start.spentSec === null || tipSec - start.spentSec <= KEPT_AFTER_SPENT_SEC,
  /** A later bond's closing reads the round's first one, so only a round without any still needs them (spec ruling, #6134 comment 19724). */
  entryProofs: (round) => !round.some((h) => h.closing) || round.some((h) => !h.emptied),
  transcripts: (round) => round.some((h) => !h.closed),
});
/** A run a proof may rest its transcript on: this many seats signed it, and fewer than five FINALs name it, which would tie it to its entry without one. */
const SHOWN_SIGNATURES = 3, FINALS_NAME_IT = 5;
const byRound = (rows) => { const out = new Map(); for (const h of rows) { const k = h.round_id ?? h.start; out.set(k, [...(out.get(k) || []), h]); } return out; };

/** What a prune asks before it deletes: `proof(hash)` a fraud proof, `runsOf(round)` the entries (ids) whose transcripts stay. Nothing of either in a store without a slash. */
export function slashNeeds(db) {
  const kept = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'slash_holds'").get() ? db.prepare('SELECT * FROM slash_holds').all() : [];
  const proofs = new Set(kept.map((h) => h.proof_id)), rounds = byRound(kept), runs = new Map();
  const runsOf = (rid) => {
    const k = toHex(new Uint8Array(rid));
    if (!runs.has(k)) runs.set(k, !rounds.has(k) || !keptUntil.transcripts(rounds.get(k)) ? [] : db.prepare(`SELECT entry_id FROM entries e WHERE round_id = ?
      AND (SELECT COUNT(*) FROM results r WHERE r.round_id = e.round_id AND r.entry_id = e.entry_id) + (SELECT COUNT(*) FROM reruns r WHERE r.round_id = e.round_id AND r.entry_id = e.entry_id) >= ${SHOWN_SIGNATURES}
      AND NOT EXISTS (SELECT 1 FROM final_sigs f WHERE f.round_id = e.round_id AND f.entry_id = e.entry_id GROUP BY f.run_id HAVING COUNT(*) >= ${FINALS_NAME_IT})`).all(rid).map((r) => new Uint8Array(r.entry_id)));
    return runs.get(k);
  };
  return { proof: (hash) => proofs.has(toHex(new Uint8Array(hash))), runsOf };
}

/** Every bond of a round, in chain order then proof id: those with a row, and, `ended`, those whose row has gone and whose table stays for good: what it paid counts for a later bond. */
export const roundBonds = (db, rid) => [...db.prepare('SELECT * FROM slash_holds WHERE round_id = ?').all(rid),
  ...db.prepare('SELECT e.*, c.table_id, 1 AS ended FROM slash_ended e JOIN slash_confirmed c ON c.start = e.start WHERE e.round_id = ? AND e.start NOT IN (SELECT start FROM slash_holds)').all(rid)]
  .sort((a, b) => a.height - b.height || (a.proof_id < b.proof_id ? -1 : a.proof_id > b.proof_id ? 1 : 0));

/**
 * Made by slash-escrow-run.js with its reads: `secAt(height, tip)`, `readSpender(row, tip)`, `holdLeft(row)`; `escrowLeft(start, tip)` -> { closed, emptied, closing } of a confirmed table's escrow,
 * null while it is not read.
 */
export function createSlashKeep({ db, secAt, readSpender, holdLeft, escrowLeft, log }) {
  for (const col of ['closed INTEGER', 'emptied INTEGER']) { try { db.exec(`ALTER TABLE slash_holds ADD COLUMN ${col}`); } catch { /* there already */ } }
  // A START WHOSE ROW HAS GONE: enough to find its table by its round, and to know it when a peer still names it
  db.exec('CREATE TABLE IF NOT EXISTS slash_ended (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL)');

  /** What the chain says of a bond at `tip`: { spentAt, closed, emptied, closing }. */
  async function standOf(h, tip) {
    await readSpender(h, tip);
    const left = await holdLeft(h);
    if (!left || left.unspent) return { spentAt: null, closed: false, emptied: false };
    if (left.back) return { spentAt: left.height, closed: true, emptied: true };
    if (left.unread || !left.table.deep) return { spentAt: left.height, closed: false, emptied: false };
    const { table } = left.table;
    // THE TABLE NAMES THE ROUND where no peer has the fraud proof any more
    if (!h.round_id && toHex(table.roundId) !== toHex(roundlessRoundId())) { h.round_id = toHex(table.roundId); db.prepare('UPDATE slash_holds SET round_id = ? WHERE start = ?').run(h.round_id, h.start); }
    return { spentAt: left.height, closed: true, emptied: true, ...(table.outputs.some((o) => o.pays === 'escrow') ? (await escrowLeft(h.start, tip)) || { closed: false, emptied: false } : {}) };
  }

  let sweptAt = null;
  /** Once a block: what became of every bond, and what its round's records are not needed for any more. */
  async function sweep(tip) {
    if (tip === sweptAt) return;
    sweptAt = tip;
    const tipSec = await secAt(tip, tip), rows = db.prepare('SELECT * FROM slash_holds').all();
    for (const h of rows) {
      const s = await standOf(h, tip).catch(() => ({ spentAt: null, closed: false, emptied: false }));
      Object.assign(h, { closed: s.closed ? 1 : 0, emptied: s.emptied ? 1 : 0, closing: s.closing === true, spentSec: Number.isInteger(s.spentAt) ? await secAt(s.spentAt, tip) : null });
      db.prepare('UPDATE slash_holds SET closed = ?, emptied = ? WHERE start = ?').run(h.closed, h.emptied, h.start);
    }
    for (const round of byRound(rows).values()) {
      if (round[0].round_id && !keptUntil.entryProofs(round)) db.prepare('DELETE FROM slash_entry_proofs WHERE round = ?').run(round[0].round_id);
      for (const h of round) if (!keptUntil.start(h, round, tipSec)) {
        db.prepare('INSERT OR IGNORE INTO slash_ended (start, height, round_id, proof_id, node) VALUES (?, ?, ?, ?, ?)').run(h.start, h.height, h.round_id, h.proof_id, h.node);
        db.prepare('DELETE FROM slash_holds WHERE start = ?').run(h.start);
        log(`[slash] start ${h.start.slice(0, 16)} is over: its row goes, its table stays`);
      }
    }
  }
  return { sweep };
}
