// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUNDS A LEAVING SEAT STILL SERVES, READ ONCE (kanban #4822, #7609). For GET /owner/leave. The first ask begins one reading of the table from its newest row down, `rows` rows a step beside the work, and only this seat's own rows. What is
// recorded from then on is told by round.js recordSignerNodes (`seatedSince`), so no row is read twice and none is missed. A round free for good is
// dropped and never read again. Until every row is read the answer names what is uncounted, and the seat is not free (fail closed).
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { FINAL_TOLERANCE_MS } from '../../arena-protocol/src/window.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { timed } from './slow.js';

/** Rounds with this seat's row and no round kept yet, looked for again at every count. */
const ABSENT_MOST = 2000;

/**
 * `endOf(contract)` ms, `accepted(roundIdBytes)` whether its settlement is accepted. Answers { rounds(), stop() }; rounds() -> { rounds: leaveStatus' rows, uncounted },
 * kept for `cacheMs`. A step reads at most `decodeMost` rounds and stops after `sliceMs`: the old rounds' pages are not in memory.
 */
export function createLeaveRounds({ round, endOf, accepted, rows = 5000, decodeMost = 500, sliceMs = 20, everyMs = 100, cacheMs = 3000, now = Date.now, clock = () => performance.now() }) {
  const me = Buffer.from(round.pubkey);
  let below = null;                 // the rows under this rowid are not read yet; null: not begun
  let queue = [], timer = null, cached = null;
  const held = new Map(), absent = new Set();   // hex -> { rid, endMs, objectionWindowMs, paying }
  function begin() {
    round.seatedSince = new Set();  // before the newest rowid is read: a row is in one of the two, or in both
    below = Number(round.db.prepare('SELECT COALESCE(MAX(rowid), 0) + 1 AS n FROM signer_nodes').get().n);
    queue = []; held.clear(); absent.clear();
  }
  const ours = (rid) => !!round.db.prepare('SELECT 1 FROM signer_nodes WHERE round_id = ? AND pubkey = ?').get(rid, me);
  /** Seats written since: a round whose committee was drawn again may have lost this seat. */
  function fresh() {
    for (const id of round.seatedSince) { if (!ours(fromHex(id))) { held.delete(id); absent.delete(id); } else if (!held.has(id)) queue.push(id); }
    round.seatedSince.clear();
  }
  function page() {
    const got = round.db.prepare('SELECT rowid AS n, round_id, pubkey = ? AS mine FROM signer_nodes WHERE rowid < ? ORDER BY rowid DESC LIMIT ?').all(me, below, rows);
    for (const r of got) if (r.mine) queue.push(toHex(new Uint8Array(r.round_id)));
    below = got.length < rows ? 0 : Number(got.at(-1).n);
  }
  function read(id) {
    const rid = fromHex(id), row = round.db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(rid);
    if (!row) { if (absent.size < ABSENT_MOST) absent.add(id); return; }
    absent.delete(id);
    let c; try { c = decodeRoundContract(new Uint8Array(row.contract)); } catch { return; }
    let endMs; try { endMs = Number(endOf(c)); } catch { endMs = Number(c.entryCloseMs); }
    const h = { rid, endMs, objectionWindowMs: Number(c.objectionWindowMs), paying: c.stakeMsat > 0n };
    if (owedOf(id, h)) held.set(id, h);
  }
  /** The round as leaveStatus reads it, or null: it is free for good. */
  function owedOf(id, h) {
    const over = Number(round.now()) >= h.endMs + h.objectionWindowMs + Number(FINAL_TOLERANCE_MS);
    const entries = over && h.paying ? round.entriesOf(h.rid).length : 0;   // read only where they decide
    const settlementAccepted = entries > 0 && accepted(h.rid);
    return over && (entries === 0 || settlementAccepted) ? null : { id, endMs: h.endMs, objectionWindowMs: h.objectionWindowMs, assigned: true, paying: h.paying, entries, settlementAccepted };
  }
  const uncounted = () => queue.length + (below > 1 ? 1 : 0);   // the rows not read yet hold at least one round
  function step() {
    if (!round.seatedSince) begin();
    fresh();
    if (queue.length < decodeMost && below > 1) page();
    const since = clock(); let n = 0;
    while (n < Math.min(queue.length, decodeMost) && (n === 0 || clock() - since < sliceMs)) { const id = queue[n++]; if (!held.has(id)) read(id); }
    queue.splice(0, n);
    if (uncounted() && !timer) {
      timer = setTimeout(() => { timer = null; try { timed('leave rounds step', step); } catch { /* the store is closed */ } }, everyMs);
      if (timer.unref) timer.unref();
    }
  }
  return {
    rounds() {
      if (cached && now() - cached.atMs < cacheMs) return cached;
      if (!timer) step();
      for (const id of [...absent]) read(id);
      const list = [];
      for (const [id, h] of held) { const r = owedOf(id, h); if (r) list.push(r); else held.delete(id); }
      cached = { rounds: list, uncounted: uncounted(), atMs: now() };
      return cached;
    },
    stop() { if (timer) clearTimeout(timer); timer = null; },
  };
}
