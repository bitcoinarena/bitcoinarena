// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS OF A SLASH, AND UNTIL WHEN (kanban #6134; the table "What a seat keeps" of spec/tla/slash-close/DESIGN.md). `keptUntil` is the one place that says it, a function for
// each kind over what the chain says of the round's bonds; what drops a record asks it: the sweep below, and transcript-prune.js for the proofs and transcripts the store holds beside
// other rounds'. A bond this seat cannot read keeps all of its round: a record goes only on what was read, 6 blocks deep, and a reorg that opens an escrow again keeps its round again.
//
// The census key and the holders' shares are not here: every node must read the same of them, also one that has no row of that slash (arena-protocol census-key-held.js).
import { roundlessRoundId } from '../../arena-protocol/src/liquidation-escrow.js';
import { decodeSlashEntryProof } from '../../arena-protocol/src/slash-entry-proof.js';
import { SLASH_TABLE_HELD_VERSION } from '../../arena-protocol/src/slash.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const KEPT_AFTER_SPENT_SEC = 31 * 86400;
/**
 * THE TABLES NO CODE OF A SEAT EVER DELETES A ROW OF (spec ruling, #6134 comment 19744 B): a round's entries and what was signed for them, and the copies below. A bond of the round can
 * be slashed for as long as it stands, so at no height is this over, and a later bond's closing for another offence reads each entry's contract and result again. Whoever adds a prune:
 * slash-keeps-6134.test.js runs them all and reads the source.
 */
export const KEPT_FOR_GOOD = Object.freeze(['entries', 'results', 'reruns', 'slash_entry_bytes']);
/**
 * `round`: the rows of one round's bonds, each `closed` (nothing more is proven for its escrow: the closing is on the chain, or its table held nothing back) and `emptied` (nothing is left
 * in its escrow, or it has none). `closing`: its closing is on the chain. `start`: one of them, `spentSec` the median time of the block that spent its hold, null while none did.
 */
export const keptUntil = Object.freeze({
  /**
   * The start row. Then one spent by a version 2 table leaves its line in slash_ended, and its fraud proof stays for good: only with it does a seat that has no such line, a new store, read
   * the round and rebuild the escrow the closing spent, which a later bond's closing takes its entries and its pays from. Any other row stays as on 2.0, `over`, and its fraud proof goes: the
   * readers of an older slash (a carrier's reserve row, GET /slash-pegin, GET /slash-releases, the claims of a slash with no round) look it up here however late.
   */
  start: (start, round, tipSec) => round.some((h) => !h.emptied) || start.spentSec === null || tipSec - start.spentSec <= KEPT_AFTER_SPENT_SEC,
  /** The round's first closing names what they proved, so none is read after it; the contract and the result each one carries stay (slashEntryBytes). */
  entryProofs: (round) => !round.some((h) => h.closing),
  transcripts: (round) => round.some((h) => !h.closed),
});
/** A run a proof may rest its transcript on: this many seats signed it, and fewer than five FINALs name it, which would tie it to its entry without one. */
const SHOWN_SIGNATURES = 3, FINALS_NAME_IT = 5;
const byRound = (rows) => { const out = new Map(); for (const h of rows) { const k = h.round_id ?? h.start; out.set(k, [...(out.get(k) || []), h]); } return out; };

/**
 * THE CONTRACT AND THE RESULT OF A SLASHED ROUND'S ENTRIES, as this seat read them for a closing, had them with a proof, or was handed them: for a seat that was not drawn for the round
 * or lost its rows. The two hashes that name them are the round's first closing's, so what is kept here was checked against them, or came with a proof that stood.
 */
export function slashEntryBytes(db) {
  db.exec('CREATE TABLE IF NOT EXISTS slash_entry_bytes (round TEXT NOT NULL, entry TEXT NOT NULL, run TEXT NOT NULL, contract BLOB NOT NULL, result BLOB, PRIMARY KEY (round, entry, run))');
  const bytes = (b) => (b ? new Uint8Array(b) : null);
  return {
    /** `runId` and `result` null for an entry read without a run. Answers whether it is new here. */
    keep: (rid, { entryId, runId, entry, result }) => Number(db.prepare('INSERT OR IGNORE INTO slash_entry_bytes (round, entry, run, contract, result) VALUES (?, ?, ?, ?, ?)')
      .run(rid, toHex(entryId), runId ? toHex(runId) : '', entry, runId ? result : null).changes) > 0,
    /** All of a round, or those of one entry (hex). */
    of: (rid, entry = null) => db.prepare(`SELECT * FROM slash_entry_bytes WHERE round = ?${entry === null ? '' : ' AND entry = ?'} ORDER BY entry, run`).all(rid, ...(entry === null ? [] : [entry]))
      .map((r) => ({ entryId: fromHex(r.entry), runId: r.run ? fromHex(r.run) : null, entry: bytes(r.contract), result: bytes(r.result) })),
  };
}

/** What a prune asks before it deletes: `proof(hash)` a fraud proof, `runsOf(round)` the entries (ids) whose transcripts stay. Nothing of either in a store without a slash. */
export function slashNeeds(db) {
  const rowsOf = (table) => (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) ? db.prepare(`SELECT * FROM ${table}`).all() : []);
  const kept = rowsOf('slash_holds'), proofs = new Set([...kept.filter((h) => !h.over), ...rowsOf('slash_ended')].map((h) => h.proof_id)), rounds = byRound(kept), runs = new Map();
  const runsOf = (rid) => {
    const k = toHex(new Uint8Array(rid));
    if (!runs.has(k)) runs.set(k, !rounds.has(k) || !keptUntil.transcripts(rounds.get(k)) ? [] : db.prepare(`SELECT entry_id FROM entries e WHERE round_id = ?
      AND (SELECT COUNT(*) FROM results r WHERE r.round_id = e.round_id AND r.entry_id = e.entry_id) + (SELECT COUNT(*) FROM reruns r WHERE r.round_id = e.round_id AND r.entry_id = e.entry_id) >= ${SHOWN_SIGNATURES}
      AND NOT EXISTS (SELECT 1 FROM final_sigs f WHERE f.round_id = e.round_id AND f.entry_id = e.entry_id GROUP BY f.run_id HAVING COUNT(*) >= ${FINALS_NAME_IT})`).all(rid).map((r) => new Uint8Array(r.entry_id)));
    return runs.get(k);
  };
  return { proof: (hash) => proofs.has(toHex(new Uint8Array(hash))), runsOf };
}

/** Every bond of a round, in chain order then proof id: those with a row, less one that is over and paid nobody, and, `ended`, those whose row has gone and whose table stays for good: what it paid counts for a later bond. */
export const roundBonds = (db, rid) => [...db.prepare('SELECT * FROM slash_holds h WHERE round_id = ? AND (h.over IS NULL OR EXISTS (SELECT 1 FROM slash_confirmed c WHERE c.start = h.start))').all(rid),
  ...db.prepare('SELECT e.*, c.table_id, 1 AS ended FROM slash_ended e JOIN slash_confirmed c ON c.start = e.start WHERE e.round_id = ? AND e.start NOT IN (SELECT start FROM slash_holds)').all(rid)]
  .sort((a, b) => a.height - b.height || (a.proof_id < b.proof_id ? -1 : a.proof_id > b.proof_id ? 1 : 0));

/**
 * Made by slash-escrow-run.js with its reads: `secAt(height, tip)`, `readSpender(row, tip)`, `holdLeft(row)`; `escrowLeft(start, tip)` -> { closed, emptied, closing } of a confirmed table's escrow,
 * null while it is not read.
 */
export function createSlashKeep({ db, secAt, readSpender, holdLeft, escrowLeft, log }) {
  for (const col of ['closed INTEGER', 'emptied INTEGER', 'over INTEGER']) { try { db.exec(`ALTER TABLE slash_holds ADD COLUMN ${col}`); } catch { /* there already */ } }
  // A START WHOSE ROW HAS GONE: enough to find its table by its round, and to know it when this seat lists its chain for starts again (slash-starts.js)
  const entryBytes = slashEntryBytes(db);
  db.exec('CREATE TABLE IF NOT EXISTS slash_ended (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL)');

  /** What the chain says of a bond at `tip`: { spentAt, closed, emptied, closing }, and `held`: a round's version 2 table spent it. */
  async function standOf(h, tip) {
    await readSpender(h, tip);
    const left = await holdLeft(h);
    if (!left || left.unspent) return { spentAt: null, closed: false, emptied: false };
    if (left.back) return { spentAt: left.height, closed: true, emptied: true };
    if (left.unread || !left.table.deep) return { spentAt: left.height, closed: false, emptied: false };
    const { table } = left.table;
    // THE TABLE NAMES THE ROUND where no peer has the fraud proof any more
    if (!h.round_id && toHex(table.roundId) !== toHex(roundlessRoundId())) { h.round_id = toHex(table.roundId); db.prepare('UPDATE slash_holds SET round_id = ? WHERE start = ?').run(h.round_id, h.start); }
    const held = !!h.round_id && table.version === SLASH_TABLE_HELD_VERSION;
    return { spentAt: left.height, held, closed: true, emptied: true, ...(table.outputs.some((o) => o.pays === 'escrow') ? (await escrowLeft(h.start, tip)) || { closed: false, emptied: false } : {}) };
  }

  let sweptAt = null;
  /** Once a block: what became of every bond, and what its round's records are not needed for any more. */
  async function sweep(tip) {
    if (tip === sweptAt) return;
    sweptAt = tip;
    const tipSec = await secAt(tip, tip), rows = db.prepare('SELECT * FROM slash_holds').all();
    for (const h of rows) {
      if (h.over) continue;
      const s = await standOf(h, tip).catch(() => ({ spentAt: null, closed: false, emptied: false }));
      Object.assign(h, { closed: s.closed ? 1 : 0, emptied: s.emptied ? 1 : 0, closing: s.closing === true, held: s.held === true, spentSec: Number.isInteger(s.spentAt) ? await secAt(s.spentAt, tip) : null });
      db.prepare('UPDATE slash_holds SET closed = ?, emptied = ? WHERE start = ?').run(h.closed, h.emptied, h.start);
    }
    for (const round of byRound(rows).values()) {
      const rid = round[0].round_id;
      if (rid && !keptUntil.entryProofs(round)) {
        for (const p of db.prepare('SELECT bytes FROM slash_entry_proofs WHERE round = ?').all(rid)) entryBytes.keep(rid, decodeSlashEntryProof(new Uint8Array(p.bytes)));
        db.prepare('DELETE FROM slash_entry_proofs WHERE round = ?').run(rid);
      }
      for (const h of round) if (!h.over && !keptUntil.start(h, round, tipSec)) {
        if (!h.held) { db.prepare('UPDATE slash_holds SET over = 1 WHERE start = ?').run(h.start); continue; }
        db.prepare('INSERT OR IGNORE INTO slash_ended (start, height, round_id, proof_id, node) VALUES (?, ?, ?, ?, ?)').run(h.start, h.height, h.round_id, h.proof_id, h.node);
        db.prepare('DELETE FROM slash_holds WHERE start = ?').run(h.start);
        log(`[slash] start ${h.start.slice(0, 16)} is over: its row goes, its table and its fraud proof stay`);
      }
    }
  }
  return { sweep };
}
