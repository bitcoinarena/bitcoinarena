// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE START ROWS FOLLOW THE CHAIN (kanban #6134, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). A row of slash_holds is written when a pass first sees a started
// bond in the census, and it is read long after the hold is spent and the bond is gone from there. So each row is held to the chain by itself: a start mined at another height gets that
// height, and one that is on the chain no more, or whose bond another filer's start spent, has no row. A start this seat missed, because its store is new or it was away, it finds on its own
// chain: a start spends a bond through a leaf that only the census key's threshold signs, so the blocks show every one, for good, and this seat's own census of a block says which of them started a bond. No peer is asked which there are.
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const display = (internalHex) => toHex(fromHex(internalHex).reverse());
/** Blocks on each side of a row's height read for a start that is no longer in that block. */
const MOVED_BLOCKS = 12;
/** A row is held to the chain until it was found there this deep. */
const SETTLED_BLOCKS = 100;
/** A block this deep is listed once and remembered (as slash-held-run.js reads a hold's spend and a close); a block less deep may still be another, and is listed at each asking. */
const DEEP_BLOCKS = 6;
/** Blocks listed at one read, and blocks whose found starts are held against this seat's census at one pass: each of those costs a census of that block. */
const LIST_BLOCKS = 288, CENSUSES_A_PASS = 8;
/** A slash start spends its bond by the start leaf, `<node key> CHECKSIGVERIFY <census key> CHECKSIG`, into a taproot output that holds the bond (census.js slashStartOf). */
const isStartLeaf = (b, i) => b[i] === 0x20 && b[i + 33] === 0xad && b[i + 34] === 0x20 && b[i + 67] === 0xac;
/** Whether a transaction has the shape of a slash start. Every start has it; whether it started a bond, this seat's census of its block says. */
const startLike = (tx) => (tx.witnesses?.[0] || []).some((x) => x.length === 68 && isStartLeaf(x, 0)) && tx.outputs[0]?.script.length === 34 && tx.outputs[0].script[0] === 0x51 && tx.outputs[0].script[1] === 0x20;
/** Whether those bytes carry a start leaf at all: a whole block is walked without parsing what cannot be a start. */
function carriesStartLeaf(raw) {
  for (let i = raw.indexOf(68); i >= 0 && i + 68 < raw.length; i = raw.indexOf(68, i + 1)) if (isStartLeaf(raw, i + 1)) return true;
  return false;
}
/** What `startsIn` answers: the transactions of a start's shape among `txs` [{ height, raw }], as [{ start, height }]. */
export const startsAmong = (txs) => txs.flatMap(({ height, raw }) => { const tx = carriesStartLeaf(raw) ? parseTransaction(raw) : null; return tx && startLike(tx) ? [{ start: display(toHex(tx.txid)), height }] : []; });

/**
 * Made by slash-release-run.js with its reads. `startsIn(from, to)` the transactions of a start's shape in those blocks of this seat's own chain, [{ start, height }], throwing while it cannot
 * read them; `entriesAt(height)` this seat's census of a block, null while it cannot be read or its scan of the census keys has not come that far; `readStart(e)` reads a census entry's
 * start and writes its row; `moved(start, height)` and `gone(start)` tell the run what became of one. Without `startsIn` a seat reads the starts at the tip alone.
 */
export function createSlashStarts({ db, tipHeight, txOut, spenderOf, startsIn = null, entriesAt, readStart, moved = () => {}, gone = () => {}, log = () => {} }) {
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
  let listed = null;                              // { from, to, wanted }: the blocks listed and remembered, and the lowest block asked about. Nothing is listed before a round that holds back asks
  let blind = null;                               // why the chain could not be listed at the last try
  const found = new Map();                        // a listed start with neither a row nor an end here -> its block, until this seat's census of that block has said whether it started a bond
  const unread = new Set();                       // those of `found` this seat could not read when it tried
  const cannot = 'its scan of the census keys has not come that far, or its Bitcoin node does not hand out blocks or transactions that old (a pruned one, or the installer\'s Electrum connection)';

  /** The starts of those blocks with neither a row nor an end here, into `found`. Throws while the chain cannot be read. */
  async function list(from, to) {
    for (const s of await startsIn(from, to)) if (s.height >= from && s.height <= to && !known(s.start)) found.set(s.start, s.height);
  }
  /**
   * Beside each pass: the blocks asked about are listed, 288 at a read, down to the lowest asked about and up to 6 below the tip, and the found starts of up to eight blocks are held against
   * this seat's census of their block. One the census shows gets its row, also with no fraud proof to be had: its round is then unknown, and it blocks as any hold of unknown round does
   * (slash-held-run.js unreadHolds). One the census does not show started no bond. One this seat cannot read stays, and is read again at the next pass.
   */
  async function listMissed(tip) {
    if (typeof startsIn !== 'function' || !listed) return;
    const next = () => (listed.wanted < listed.from ? [Math.max(listed.wanted, listed.from - LIST_BLOCKS), listed.from - 1] : [listed.to + 1, Math.min(tip - DEEP_BLOCKS, listed.to + LIST_BLOCKS)]);
    let [from, to] = next();
    try {
      for (; from <= to; [from, to] = next()) { await list(from, to); Object.assign(listed, { from: Math.min(from, listed.from), to: Math.max(to, listed.to) }); blind = null; }
    } catch (e) {
      if (!blind) log(`[slash] this seat cannot read the blocks ${from} to ${to} of its own chain for slash starts (${e.message}): until it can, it signs no table and no closing of a round of that time`);
      blind = String(e.message);
    }
    for (const start of [...found.keys()].filter(known)) { found.delete(start); unread.delete(start); }   // the pass has read it at the tip since: no census for it
    for (const height of [...new Set(found.values())].slice(0, CENSUSES_A_PASS)) {
      const entries = await Promise.resolve(entriesAt(height)).catch(() => null);
      for (const start of [...found].filter(([, h]) => h === height).map(([s]) => s)) {
        const e = entries && entries.find((x) => x.hold && x.advert && display(x.hold.txid) === start);
        if (e && !known(start)) await readStart(e).catch(() => null);
        found.delete(start);
        if (entries && (!e || known(start))) { unread.delete(start); continue; }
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
   * hold lived one block is in no census but that block's. So the seat lists those blocks of its own chain: the deep ones beside its passes, the last ones here, at the asking. It may lack a
   * start while they are not listed to their end, or cannot be read, and while a start found there has no row. A start it did not find there does not exist: no peer is asked.
   */
  async function lacksStart(from, to) {
    if (typeof startsIn !== 'function') return null;
    listed ??= { from, to: from - 1, wanted: from };
    listed.wanted = Math.min(listed.wanted, from);
    const tail = listed.to + 1;
    if (listed.from > from || tail < to - 2 * DEEP_BLOCKS + 1) {
      return blind ? `this seat cannot read its own chain for the slash starts of blocks ${from} to ${to} (${blind}): it signs nothing of that round until its Bitcoin node hands those blocks out`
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
