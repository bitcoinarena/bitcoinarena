// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE START ROWS FOLLOW THE CHAIN (kanban #6134, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). A row of slash_holds is written when a pass first sees a started
// bond in the census, and it is read long after the hold is spent and the bond is gone from there. So each row is held to the chain by itself: a start mined at another height gets that
// height, and one that is on the chain no more, or whose bond another filer's start spent, has no row. A start this seat missed, because its store is new or it was away, it finds on its own
// chain: a start spends a bond through a leaf that only the census key's threshold signs, so the blocks show every one, for good, and this seat's own census of a block says which of them started a bond. No peer is asked which there are.
// What makes it look: a round that holds back asks about its blocks (lacksStart), and the census at the tip names the starts of the slashes still open (spentHoldsOf), so a seat with no
// row of one reads it, and its round then asks about the rest.
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';

const display = (internalHex) => toHex(fromHex(internalHex).reverse());
/** Blocks on each side of a row's height read for a start that is no longer in that block. */
const MOVED_BLOCKS = 12;
/** A row is held to the chain until it was found there this deep. */
const SETTLED_BLOCKS = 100;
/** A block this deep is listed once and remembered (as slash-held-run.js reads a hold's spend and a close); a block less deep may still be another, and is listed at each asking. */
const DEEP_BLOCKS = 6;
/** Blocks listed at one read at most, and blocks whose found starts are held against this seat's census at one pass: each of those costs a census of that block. */
const LIST_BLOCKS = 288, CENSUSES_A_PASS = 8;
/** A slash start spends its bond by the start leaf, `<node key> CHECKSIGVERIFY <census key> CHECKSIG`, into a taproot output that holds the bond (census.js slashStartOf). */
const isStartLeaf = (b, i) => b[i] === 0x20 && b[i + 33] === 0xad && b[i + 34] === 0x20 && b[i + 67] === 0xac;
/** The script a taproot script spend ran: the item before the control block, the annex left aside, as the census reads it. */
const leafOf = (stack = []) => { const items = stack.length > 2 && stack[stack.length - 1][0] === 0x50 ? stack.slice(0, -1) : stack; return items[items.length - 2]; };
/** Whether a transaction has the shape of a slash start. Every start has it; whether it started a bond, this seat's census of its block says. */
const startLike = (tx) => { const leaf = leafOf(tx.witnesses?.[0]), hold = tx.outputs[0]; return !!leaf && leaf.length === 68 && isStartLeaf(leaf, 0) && !!hold && hold.script.length === 34 && hold.script[0] === 0x51 && hold.script[1] === 0x20; };
/** Whether those bytes carry a start leaf at all: a whole block is walked without parsing what cannot be a start. */
function carriesStartLeaf(raw) {
  for (let i = raw.indexOf(68); i >= 0 && i + 68 < raw.length; i = raw.indexOf(68, i + 1)) if (isStartLeaf(raw, i + 1)) return true;
  return false;
}
/** What `startsIn` answers: the transactions of a start's shape among `txs` [{ height, raw }], as [{ start, height }]. */
export const startsAmong = (txs) => txs.flatMap(({ height, raw }) => { const tx = carriesStartLeaf(raw) ? parseTransaction(raw) : null; return tx && startLike(tx) ? [{ start: display(toHex(tx.txid)), height }] : []; });
/**
 * THE STARTED BONDS OF A CENSUS, WHATEVER IT MAKES OF THEIR NODES (kanban #6134): the entries with a hold, and those the census left out while the bond stands: its node stepped out
 * (serving = false), declares no role, speaks another version, sums below the floor. A census is about who serves; a slash is about the bond, and its players are owed whatever the node
 * says of itself after. A left-out bond stands where it carries its hold, its advertisement and its script: the census gives a script only to a bond whose template, maturity and key it
 * checked. Read by this one function at the tip and at a start's own block, so a seat that was up and one that comes later read the same bond the same way.
 */
export const startedIn = ({ entries = [], excluded = [] }) => [...entries, ...excluded].filter((e) => e.hold && e.advert && e.advert.bondScriptTemplateVersion === BOND_TEMPLATE_V3 && e.script);
/**
 * A CENSUS OF A BLOCK THE SCAN OF THE CENSUS KEYS HAS NOT REACHED leaves out every bond under a key not read yet: no census to take a missing start from. `read(height)` where the scan
 * has come that far, null until then.
 */
export const whereScanned = (scannedTo, read) => async (height) => { const to = scannedTo(); return to !== null && to >= height ? read(height) : null; };
/**
 * THE SLASHES A CENSUS SHOWS STILL OPEN, BY THEIR STARTS, [{ start, height }]: the bonds whose hold is spent while its key is still named (arena-protocol census-key-held.js
 * censusHoldsSpent, kept beside the census as `heldStarts`). No census shows such a bond among its started ones any more, and a seat with no row of it would never look for it. NULL FOR A
 * CENSUS KEPT BEFORE IT CARRIED THEM: that census says nothing of open slashes, which is not that there are none.
 *
 * ONLY UNDER A CENSUS KEY THAT STANDS, `standing` the scan's list [{ publicKey }]. The walk names every bond spent through a start leaf, and anybody can make a bond, a start and a spend
 * under a key of their own: a census of that block for each, to learn that it started none. A bond the census of its block counts names a key that stood at its confirmation
 * (census-key.js bondNamesStandingKey), a key that stands leaves the list only with its block, and a reshare keeps the public key: so no start the census shows is left out here.
 * Read only where the scan is at that census (server.js): before, the list is short of keys.
 */
export function spentHoldsOf(census, standing) {
  if (!Array.isArray(census.heldStarts)) return null;
  const keysThatStand = new Set(standing.map((k) => toHex(k.publicKey)));
  return census.heldStarts.filter((h) => keysThatStand.has(h.key)).map((h) => ({ start: display(h.txid), height: h.height }));
}

/**
 * Made by slash-release-run.js with its reads. `startsIn(from, to)` the transactions of a start's shape in those blocks of this seat's own chain, [{ start, height }], throwing while it cannot
 * read them; `startedAt(height)` the started bonds of this seat's census of a block (startedIn), null while it cannot be read or its scan of the census keys has not come that far;
 * `spentAtTip()` the slashes the census at the tip shows still open (spentHoldsOf), null while that is not known;
 * `readStart(e)` reads one of them and writes its row; `moved(start, height)` and `gone(start)` tell the run what became of one. Without `startsIn` and `spentAtTip` a seat reads the
 * starts at the tip alone.
 */
export function createSlashStarts({ db, tipHeight, txOut, spenderOf, startsIn = null, startedAt, spentAtTip = null, readStart, moved = () => {}, gone = () => {}, log = () => {} }) {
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
  const known = (start) => !!rowOf(start) || !!db.prepare('SELECT 1 FROM slash_ended WHERE start = ?').get(start);
  let wanted = null;                              // the lowest block a round has asked about. Nothing is listed before a round that holds back asks
  let kept = null;                                // { from, to }: the blocks listed and remembered, all 6 deep. They begin 6 below the tip and grow both ways
  const blind = { up: null, down: null };         // why the newer blocks, and why the older ones, could not be listed at the last try
  const found = new Map();                        // a listed start with neither a row nor an end here -> its block, until this seat's census of that block has said whether it started a bond
  const unread = new Set();                       // those of `found` this seat could not read when it tried
  const cannot = 'its scan of the census keys has not come that far, or its Bitcoin node does not hand out that block';
  const notStarted = new Map();                   // a start the census of its block, 6 deep, did not show as a started bond -> that block: the tip's census naming it there again costs no census more
  let tipTaken = null;                            // the tip whose census last said which slashes are open

  /**
   * THE OPEN SLASHES OF THE TIP'S CENSUS, into `found`: once at a tip, and no block is read for it. A census that does not say (null: kept before it carried them, not readable, its
   * scan behind) is asked again at the next pass, and nothing found before is given up for it.
   */
  async function takeSpent(tip) {
    if (typeof spentAtTip !== 'function' || tipTaken === tip) return;
    const open = await Promise.resolve().then(spentAtTip).catch(() => null);
    if (!open) return;
    tipTaken = tip;
    for (const { start, height } of open) if (notStarted.get(start) !== height) found.set(start, height);   // one with a row or an end here leaves `found` below, before any census
  }

  /** The starts of those blocks with neither a row nor an end here, into `found`. Throws while the chain cannot be read. */
  async function list(from, to) {
    for (const s of await startsIn(from, to)) if (s.height >= from && s.height <= to && !known(s.start)) found.set(s.start, s.height);
  }
  const reads = { up: LIST_BLOCKS, down: LIST_BLOCKS };   // blocks at the next read each way: halved after a read that failed, doubled after one that did not
  /**
   * The remembered blocks grown one way, as far as `next(blocks at a read)` says. A read that fails ends that way alone and is said once; it is tried again with half the blocks, so the
   * remembered ones come to stand at the very block this seat cannot read.
   */
  async function grow(way, next) {
    let [from, to] = next(reads[way]);
    try {
      for (; from <= to; [from, to] = next(reads[way])) { await list(from, to); kept = { from: Math.min(from, kept.from), to: Math.max(to, kept.to) }; reads[way] = Math.min(LIST_BLOCKS, reads[way] * 2); }
      blind[way] = null;
    } catch (e) {
      reads[way] = Math.max(1, reads[way] >> 1);
      if (!blind[way]) log(`[slash] this seat cannot read the blocks ${from} to ${to} of its own chain for slash starts (${e.message}): until it can, it signs no table and no closing of a round that reaches into them`);
      blind[way] = String(e.message);
    }
  }
  /**
   * Beside each pass. The open slashes of the tip's census are taken (takeSpent). Once a round has asked, the remembered blocks begin 6 below the tip, grow up with it, and grow down to
   * the lowest block asked about: so a block the chain may still replace is never remembered, and an old block this seat cannot read keeps no newer round waiting. Then, round or none,
   * the found starts of up to eight blocks are held against this seat's census of their block. One
   * the census shows gets its row, also with no fraud proof to be had: its round is then unknown, and it blocks as any hold of unknown round does (slash-held-run.js unreadHolds). One the
   * census does not show started no bond. One whose census or bytes this seat cannot read stays, behind the others, and is read again at the next pass.
   */
  async function listMissed(tip) {
    await takeSpent(tip);
    if (typeof startsIn === 'function' && wanted !== null) {
      const deep = tip - DEEP_BLOCKS;
      kept ??= { from: deep + 1, to: deep };
      await grow('up', (n) => [kept.to + 1, Math.min(deep, kept.to + n)]);
      await grow('down', (n) => [Math.max(wanted, kept.from - n), kept.from - 1]);
    }
    for (const start of [...found.keys()].filter(known)) { found.delete(start); unread.delete(start); }   // the pass has read it at the tip since: no census for it
    for (const height of [...new Set(found.values())].slice(0, CENSUSES_A_PASS)) {
      const started = await Promise.resolve(startedAt(height)).catch(() => null);
      for (const start of [...found].filter(([, h]) => h === height).map(([s]) => s)) {
        const e = started && started.find((x) => display(x.hold.txid) === start);
        if (e && !known(start)) await readStart(e).catch(() => null);
        found.delete(start);
        if (started && !e && tip - height >= DEEP_BLOCKS) notStarted.set(start, height);   // less deep, a reorg can still put the start into that block
        if (started && (!e || known(start))) { unread.delete(start); continue; }
        if (!unread.has(start)) log(`[slash] this seat cannot read the slash start ${start.slice(0, 16)} of block ${height} yet (${cannot}): until it can, it signs no table and no closing of a round of that time`);
        unread.add(start);
        found.set(start, height);                 // behind the others
      }
    }
  }
  let listing = null;
  /** One listing at a time, beside the pass that starts it: a walk over old blocks and a census for a found start must not hold a release up. Answers the listing that runs. */
  const readMissed = (tip) => (listing ??= listMissed(tip).catch((e) => log(`[slash] the chain was not listed for missed starts: ${e.message}`)).finally(() => { listing = null; }));
  /**
   * WHY THIS SEAT MAY LACK A START between two heights; null where it does not. A new store has to know what an ended bond of a round paid before it reads a later one, and a start whose
   * hold lived one block is in no census but that block's. So the seat lists those blocks of its own chain: the deep ones beside its passes, the last ones, at most 12, here at the asking.
   * It may lack a start while they are not listed to their end, or cannot be read, and while a start found there has no row. A start it did not find there does not exist: no peer is asked.
   */
  async function lacksStart(from, to) {
    if (typeof startsIn !== 'function') return null;
    wanted = Math.min(wanted ?? from, from);
    const down = !!kept && kept.from <= from, tail = down ? Math.max(from, kept.to + 1) : from;
    if (to - tail >= 2 * DEEP_BLOCKS) {
      const why = kept ? blind[down ? 'up' : 'down'] : null;
      return why ? `this seat cannot read its own chain for the slash starts of blocks ${from} to ${to} (${why}): it signs nothing of that round until its Bitcoin node hands those blocks out`
        : `this seat has not read its own chain for the slash starts of blocks ${from} to ${to} yet`;
    }
    try { if (tail <= to) await list(tail, to); } catch (e) { return `this seat cannot read the blocks ${tail} to ${to} of its own chain for slash starts (${e.message})`; }
    for (const [start, height] of found) {
      if (height < from || height > to || known(start)) continue;
      return unread.has(start) ? `this seat cannot read the slash start ${start.slice(0, 16)} of block ${height} yet: ${cannot}` : `the slash start ${start.slice(0, 16)} of block ${height} is not read here yet`;
    }
    return null;
  }

  return { place, follow, readMissed, lacksStart };
}
