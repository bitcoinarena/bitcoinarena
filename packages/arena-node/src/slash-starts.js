// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE START ROWS FOLLOW THE CHAIN (kanban #6134, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). A row of slash_holds is written when a pass first sees a started
// bond in the census, and it is read long after the hold is spent and the bond is gone from there. So each row is held to the chain by itself: a start mined at another height gets that
// height, and one that is on the chain no more, or whose bond another filer's start spent, has no row. A start this seat missed is named by a peer: a hint, read off this seat's own
// chain and its own census of that block before a row is written, so a peer can withhold one and hand over nothing false.
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { arbitrationCommitmentIn } from '../../arena-protocol/src/arbitration-tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const display = (internalHex) => toHex(fromHex(internalHex).reverse());
/** Blocks on each side of a row's height read for a start that is no longer in that block. */
const MOVED_BLOCKS = 12;
/** A row is held to the chain until it was found there this deep. */
const SETTLED_BLOCKS = 100;
/** Peers are asked what this seat missed once in so many blocks. */
const ASK_BLOCKS = 6;
const PEERS_AT_ONCE = 8;
/** The most starts a door names, and a reader takes of a list. */
export const STARTS_NAMED = 1024;
/** Hints of one peer read off the chain at one asking: each may cost a census of its block. */
export const HINTS_PER_PEER = 4;
/** A hint that showed no start is read again after so many blocks: this seat's node may not have had the block. */
const HINT_REST_BLOCKS = 144;
const HINTS_REMEMBERED = 4096;
/** A slash start spends its bond by the start leaf, which is this long, and names its proof. */
const START_LEAF_BYTES = 68;
const looksLikeAStart = (tx) => (tx.witnesses?.[0] || []).some((x) => x.length === START_LEAF_BYTES) && !!arbitrationCommitmentIn(tx.outputs);

/**
 * Made by slash-release-run.js with its reads. `entriesAt(height)` this seat's census of a block, null while it cannot be read; `peers()` the census' keys; `readStart(e)` reads a census
 * entry's start and writes its row; `moved(start, height)` and `gone(start)` tell the run what became of one.
 */
export function createSlashStarts({ me, db, tipHeight, txOut, rawTx, spenderOf, entriesAt, peers, urlOf, getJson, readStart, moved = () => {}, gone = () => {}, log = () => {} }) {
  // THE TIP AT WHICH THE CHAIN LAST HELD A START WHERE ITS ROW SAYS, once its bond has left the census: a seat that was away through a reorg looks again, however old the row is
  try { db.exec('ALTER TABLE slash_holds ADD COLUMN placed_height INTEGER'); } catch { /* there already */ }
  const rowOf = (start) => db.prepare('SELECT * FROM slash_holds WHERE start = ?').get(start);

  function place(start, height) {
    const h = rowOf(start);
    if (!h || h.height === height) return;
    db.prepare('UPDATE slash_holds SET height = ?, unspent_height = NULL, placed_height = NULL WHERE start = ?').run(height, start);
    moved(start, height);
    log(`[slash] start ${start.slice(0, 16)} is in block ${height}, not ${h.height}: its row is corrected`);
  }
  function drop(start, why) {
    db.prepare('DELETE FROM slash_holds WHERE start = ?').run(start);
    gone(start);
    log(`[slash] start ${start.slice(0, 16)} has no row any more: ${why}`);
  }

  /** The height at which the chain holds a row's start now; null where it holds another start of that bond or none; undefined while this seat cannot say. */
  async function heightNow(h, tip) {
    const [, txid, vout] = /^([0-9a-f]{64}):(\d+)$/.exec(h.bond) || [];
    if (!txid) return undefined;
    const bond = [display(txid), Number(vout)], hold = await txOut(h.start, 0);
    if (hold && hold.confirmations > 0) return tip - hold.confirmations + 1;
    const back = await txOut(...bond);
    if (back && back.confirmations > 0) return null;
    if (typeof spenderOf !== 'function') return undefined;
    for (const [from, to] of [[h.height, h.height], [Math.max(0, h.height - MOVED_BLOCKS), Math.min(tip, h.height + MOVED_BLOCKS)]]) {
      const by = await spenderOf(...bond, from, to);
      if (by) return by.txid === h.start ? by.height : null;
    }
    return undefined;
  }

  const lookedAt = new Map();                     // start -> the tip it was last looked for at
  /** Every row held to the chain: by the census' `started` bonds where one names it, else by what spent its bond. */
  async function follow(started, tip) {
    const heights = new Map(started.map((e) => [display(e.hold.txid), e.hold.height])), startOfBond = new Map(started.map((e) => [`${toHex(e.txid)}:${e.vout}`, display(e.hold.txid)]));
    for (const h of db.prepare('SELECT * FROM slash_holds').all()) {
      if (heights.has(h.start)) { place(h.start, heights.get(h.start)); continue; }
      if (startOfBond.has(h.bond)) { drop(h.start, `the chain holds the start ${startOfBond.get(h.bond).slice(0, 16)} of that bond`); continue; }
      if (lookedAt.get(h.start) === tip || h.placed_height - h.height >= SETTLED_BLOCKS) continue;
      const at = await heightNow(h, tip).catch(() => undefined);
      if (await tipHeight() !== tip) return;      // a depth read under another tip names another height
      lookedAt.set(h.start, tip);
      if (at === undefined) continue;
      if (at === null) { drop(h.start, 'the chain holds it no more'); continue; }
      place(h.start, at);
      db.prepare('UPDATE slash_holds SET placed_height = ? WHERE start = ?').run(tip, h.start);
    }
  }

  // ---- THE STARTS THIS SEAT MISSED ----
  /** The census entry whose bond that transaction started, in this seat's own census of that block; null where there is none. */
  async function startedAt(start, height) {
    const raw = await rawTx(start, height);
    if (!raw || !looksLikeAStart(parseTransaction(raw))) return null;
    return ((await entriesAt(height)) || []).find((e) => e.hold && e.advert && display(e.hold.txid) === start) || null;
  }
  const refused = new Map();                      // `${start}:${height}` a peer named and the chain did not show -> the tip then
  let askedWindow = null, nextPeer = 0;
  const has = (s) => rowOf(s.start)?.height === s.height || !!db.prepare('SELECT 1 FROM slash_ended WHERE start = ?').get(s.start);
  /** Once in 6 blocks eight peers, the next eight the next time, are asked which starts they have read; those this seat has no row of, or at another height, are read off its own chain. */
  async function readMissed(tip) {
    const window = Math.floor(tip / ASK_BLOCKS), others = peers().filter((k) => k !== me && urlOf(k));
    if (typeof entriesAt !== 'function' || !others.length || window === askedWindow) return;
    askedWindow = window;
    const asked = Array.from({ length: Math.min(PEERS_AT_ONCE, others.length) }, (_, i) => others[(nextPeer + i) % others.length]);
    nextPeer = (nextPeer + asked.length) % others.length;
    const lists = await Promise.all(asked.map((k) => getJson(`${urlOf(k)}/slash-releases?names=1`, AbortSignal.timeout(8000)).then((s) => (Array.isArray(s.starts) ? s.starts.slice(0, STARTS_NAMED) : []), () => [])));
    if (refused.size > HINTS_REMEMBERED) refused.clear();
    for (const list of lists) {
      const lacks = list.filter((s) => s && /^[0-9a-f]{64}$/.test(s.start) && Number.isInteger(s.height) && s.height >= 0 && s.height <= tip && !has(s) && !(tip - refused.get(`${s.start}:${s.height}`) < HINT_REST_BLOCKS));
      for (const hint of lacks.slice(0, HINTS_PER_PEER)) {
        const e = has(hint) ? null : await startedAt(hint.start, hint.height).catch(() => null);
        if (e) await readStart(e).catch(() => null);
        if (!has(hint)) refused.set(`${hint.start}:${hint.height}`, tip);
      }
    }
  }
  /** GET /slash-releases?names=1: the starts this seat has rows of, and those that are over and paid somebody (slash-keep.js), newest first. An older seat answers with its newest 64 and all it built for them, which reads the same. */
  const named = () => db.prepare(`SELECT start, height FROM slash_holds UNION SELECT e.start, e.height FROM slash_ended e JOIN slash_confirmed c ON c.start = e.start
    ORDER BY height DESC, start LIMIT ?`).all(STARTS_NAMED);

  return { place, follow, readMissed, named };
}
