// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE START ROWS FOLLOW THE CHAIN (kanban #6134, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). A row of slash_holds is written when a pass first sees a started
// bond in the census, and it is read long after the hold is spent and the bond is gone from there. So each row is held to the chain by itself: a start mined at another height gets that
// height, and one that is on the chain no more, or whose bond another filer's start spent, has no row. A start this seat missed is named by a peer: a hint, held against this seat's own
// census of that block before a row is written. So a peer can withhold a start and hand over nothing false, and how many peers name one counts for nothing: the chain says whether it is so.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const display = (internalHex) => toHex(fromHex(internalHex).reverse());
/** Blocks on each side of a row's height read for a start that is no longer in that block. */
const MOVED_BLOCKS = 12;
/** A row is held to the chain until it was found there this deep. */
const SETTLED_BLOCKS = 100;
/** Peers are asked what this seat missed once in so many blocks. */
const ASK_BLOCKS = 6;
const PEERS_AT_ONCE = 8;
/** The most starts a door names, and a seat keeps of one peer's. */
export const STARTS_NAMED = 1024;
/** Starts of one peer held against the chain at one asking: each costs this seat's census of its block. */
export const HINTS_PER_PEER = 4;
/** What the chain refused is read again after so many blocks, and blocks nothing until then. */
const HINT_REST_BLOCKS = 144;
const HINTS_REMEMBERED = 4096;
/** So many peers' lists before this seat says that it has missed no start; fewer, but one at least, once it has asked every peer there is. */
const LISTS_WANTED = 4;
/** Lists older than this say nothing of what the seat missed since: a machine that slept. Two askings. */
const LISTS_OLD_BLOCKS = 12;

/**
 * Made by slash-release-run.js with its reads. `entriesAt(height)` this seat's census of a block, null while it cannot be read; `peers()` the census' keys; `readStart(e)` reads a census
 * entry's start and writes its row; `moved(start, height)` and `gone(start)` tell the run what became of one.
 */
export function createSlashStarts({ me, db, tipHeight, txOut, spenderOf, entriesAt, peers, urlOf, getJson, readStart, moved = () => {}, gone = () => {}, log = () => {} }) {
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
  /** The census entry whose bond that transaction started, in this seat's own census of that block; null where that census has none; undefined while it cannot be read. */
  async function startedAt(start, height) {
    const entries = await entriesAt(height);
    return entries ? entries.find((e) => e.hold && e.advert && display(e.hold.txid) === start) || null : undefined;
  }
  const othersNow = () => peers().filter((k) => k !== me && urlOf(k));
  const nameOf = (s) => `${s.start}:${s.height}`;
  const refused = new Map();                      // a named start this seat's census of its block does not show -> the tip then
  const places = new Map();                       // peer -> name -> { start, height } it named and this seat has not held against its chain yet. One place for each peer, the one read longest ago first
  const unread = new Set();                       // the names this seat could not hold against its chain when it tried
  let askedWindow = null, nextPeer = 0, askedPeers = 0, answers = 0, heardTip = null;
  const isOver = (start) => !!db.prepare('SELECT 1 FROM slash_ended WHERE start = ?').get(start), has = (s) => rowOf(s.start)?.height === s.height || isOver(s.start);
  const rests = (s, tip) => tip - refused.get(nameOf(s)) < HINT_REST_BLOCKS;

  /**
   * ONE PEER'S TURN: up to four of its starts, the first named first, each held against this seat's census of its block. One that census shows gets its row. One this seat cannot read stays,
   * behind the others, and is read again at the peer's next turn. One the census does not show there is refused, and the turn ends. If it shows no bond that transaction started at all, the
   * rest of that peer's place goes too, until the peer names it again: whoever makes starts up holds a closing up for one census at each asking, not for a thousand.
   */
  async function readTurn(theirs, tip) {
    let reads = 0;
    for (const [name, hint] of [...theirs]) {
      if (has(hint) || rests(hint, tip)) { theirs.delete(name); continue; }
      if (reads === HINTS_PER_PEER) return;
      reads++;
      const e = await startedAt(hint.start, hint.height).catch(() => undefined);
      if (e) await readStart(e).catch(() => null);
      theirs.delete(name);
      if (has(hint)) { unread.delete(name); continue; }
      if (e === undefined || (e && !rowOf(hint.start))) {
        if (!unread.has(name)) log(`[slash] this seat cannot read off its own chain the slash start ${hint.start.slice(0, 16)}, which a peer names in block ${hint.height}: until it can, it signs no closing and no table of a round of that time. `
          + 'A Bitcoin node without its old blocks (a pruned one, or the installer\'s Electrum connection) does not hand them out; connected to a full node this seat goes on by itself.');
        unread.add(name);
        theirs.set(name, hint);
        continue;
      }
      unread.delete(name);
      refused.set(name, tip);
      if (!e) theirs.clear();                     // with `e` the start is on the chain at another height, where its row stands
      return;
    }
  }
  /** Once in 6 blocks eight peers, the next eight the next time, are asked which starts they have read. Those this seat has no row of, or at another height, wait in that peer's place for its turn: eight peers' turns an asking. */
  async function askMissed(tip) {
    const window = Math.floor(tip / ASK_BLOCKS), others = othersNow();
    if (typeof entriesAt !== 'function' || window === askedWindow) return;
    askedWindow = window;
    for (const k of places.keys()) if (!others.includes(k)) places.delete(k);
    if (!others.length) return;
    const asked = Array.from({ length: Math.min(PEERS_AT_ONCE, others.length) }, (_, i) => others[(nextPeer + i) % others.length]);
    nextPeer = (nextPeer + asked.length) % others.length;
    const lists = await Promise.all(asked.map((k) => getJson(`${urlOf(k)}/slash-releases?names=1`, AbortSignal.timeout(8000)).then((s) => s.starts.slice(0, STARTS_NAMED).filter((x) => x && /^[0-9a-f]{64}$/.test(x.start) && Number.isInteger(x.height) && x.height >= 0)).catch(() => null)));
    for (const [name, at] of refused) if (!(tip - at < HINT_REST_BLOCKS)) refused.delete(name);
    if (unread.size > HINTS_REMEMBERED) unread.clear();
    for (const [i, list] of lists.entries()) if (list) {
      const theirs = places.get(asked[i]) || new Map();
      // WHAT IT NAMED BEFORE STAYS UNTIL IT IS READ: a full place takes no more, and the peer names the rest again
      for (const s of list) if (theirs.size < STARTS_NAMED && s.height <= tip && !has(s) && !rests(s, tip)) theirs.set(nameOf(s), { start: s.start, height: s.height });
      places.set(asked[i], theirs);
      answers++;
      heardTip = tip;
    }
    askedPeers += asked.length;
    for (const [peer, theirs] of places) { for (const [name, hint] of theirs) if (has(hint) || rests(hint, tip)) theirs.delete(name); if (!theirs.size) places.delete(peer); }
    for (const [peer, theirs] of [...places].slice(0, PEERS_AT_ONCE)) {
      await readTurn(theirs, tip);
      places.delete(peer);                        // and to the back: the next asking starts with the peers this one did not come to
      if (theirs.size) places.set(peer, theirs);
    }
  }
  let asking = null;
  /** One asking at a time, beside the pass that starts it: eight doors that do not answer and a census for each hint must not hold a release up. Answers the asking that runs. */
  const readMissed = (tip) => (asking ??= askMissed(tip).catch((e) => log(`[slash] the peers were not asked for missed starts: ${e.message}`)).finally(() => { asking = null; }));
  /**
   * WHY THIS SEAT MAY LACK A START between two heights, at its tip; null where it does not. It has not heard enough peers, or not since 12 blocks; or a peer names a start of those blocks that
   * this seat has not held against its own chain yet, or cannot read there. A new store has to know what an ended bond of a round paid before it reads a later one, and the peers whose stores are
   * new name nothing: so one that names it is enough, and silence proves nothing. A start the chain refused blocks nothing, however many name it.
   */
  function lacksStart(from, to, tip) {
    if (typeof entriesAt !== 'function') return null;
    const others = othersNow();
    if (askedWindow !== null && !others.length) return null;
    if (heardTip === null || tip - heardTip > LISTS_OLD_BLOCKS || (answers < LISTS_WANTED && askedPeers < others.length)) return 'this seat\'s peers have not told it yet which slashes it missed';
    for (const theirs of places.values()) for (const [name, s] of theirs) {
      if (s.height < from || s.height > to || rowOf(s.start) || isOver(s.start) || rests(s, tip)) continue;
      return unread.has(name) ? `a peer names the slash start ${s.start.slice(0, 16)} in block ${s.height}, which this seat cannot read off its own chain: it signs nothing of that round until it is connected to a Bitcoin node that has that block`
        : `a peer names the slash start ${s.start.slice(0, 16)}, which this seat has not held against its own chain yet`;
    }
    return null;
  }
  /** GET /slash-releases?names=1: the starts this seat has rows of, but for those that are over and paid nobody, and those whose row has gone (slash-keep.js), newest first. An older seat answers with its newest 64 and all it built for them, which reads the same. */
  const named = () => db.prepare(`SELECT start, height FROM slash_holds h WHERE h.over IS NULL OR EXISTS (SELECT 1 FROM slash_confirmed c WHERE c.start = h.start) UNION SELECT e.start, e.height FROM slash_ended e JOIN slash_confirmed c ON c.start = e.start
    ORDER BY height DESC, start LIMIT ?`).all(STARTS_NAMED);

  return { place, follow, readMissed, lacksStart, named };
}
