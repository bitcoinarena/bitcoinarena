// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PLAYER WHOSE STAKE IS LOCKED COMES BACK TO THE ROUND (kanban #7814): the press is kept with its lock's own record (page-lock.js), from the intent on, with the
// entry as it was built before the lock. The page reads it here and goes on; it makes no second stake and no entry of another kind. Model: spec/tla/way-back.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { bindLockEntry, changeKeptPress, keptLocks, lockRecordOf, markLockCommitted, onLockRecord, orderKeyLeft, putRoomy, storageKeys } from './page-lock.js';
import { ENTRY_REFUSED, SECOND_STAKE } from './stakes.js';

const NO_KEY = new Uint8Array(32);

/**
 * WHAT IS KEPT OF A PRESS: its way in, the player's choice, the built entry's bytes, and what opens them later - the session key's PKCS#8 hex (a browser key object
 * cannot be stored) and a hidden move's salt. The set of markets confirmed a second time was used by the build and is not needed again. `untilMs`: key and salt go then.
 */
export function pressToKeep(joinAs, { round, entry }, { untilMs = 0, chosen = null } = {}) {
  const { way, choice, keep = {}, hidden = null } = joinAs;
  return { way, choice, own: chosen || joinAs.asked || joinAs.hiding || joinAs.chosen || null, key: keep.key || null, salt: hidden ? toHex(hidden.salt) : null, untilMs: Number(untilMs) || 0,
    entry: toHex(encodeEntryContract(way === 'run' ? { ...entry, roundId: round.id, sessionPubkey: NO_KEY } : entry)) };
}

/** The join's two halves again (entry-before-lock.js), as `entryChoice` and `buildChosenEntry` made them: nothing of the round's fees or its game's manifest is read. */
export function pressFromKept(press, round) {
  const whole = decodeEntryContract(fromHex(press.entry)), { way, choice, own, key } = press;
  const { roundId, sessionPubkey, ...run } = whole, entry = way === 'run' && !press.sent ? run : whole;
  const joinAs = { way, choice, ...(own ? { [CHOICE_OF[way]]: { ...own } } : {}), sessionPubkey, commit: whole.commit || null, pick: whole.pick ?? null, keep: { key },
    keyPkcs8: way === 'move' || whole.limitPrice ? key : null, ...(way === 'move' ? { hidden: { move: own.move, salt: press.salt ? fromHex(press.salt) : null } } : {}), ...(whole.limitPrice ? { limitPrice: whole.limitPrice } : {}) };
  return { joinAs, built: { round, entry, stakePoint: whole.stakePoint } };
}

/** This join's record of its press (entry-before-lock.js joinPress) with the choice a kept one was made of. */
export const pressBack = (press, { way, own }) => ({ ...press, asked: null, hiding: null, chosen: null, ...(own ? { [CHOICE_OF[way]]: { ...own } } : {}) });
const CHOICE_OF = { asked: 'asked', move: 'hiding', pick: 'chosen' };
/** Every seat that was asked refused this entry: the press of the lock it is named on is over, and its key and salt go. Not that of a newer lock (kanban #1584). */
export function pressRefused(storage, roundIdHex, entry, why) {
  const id = toHex(entryId(entry));
  return onLockRecord({ roundId: fromHex(roundIdHex) }, () => changeKeptPress(storage, roundIdHex, (p, l) => (l.entry === id ? { ...p, key: null, salt: null, over: ENTRY_REFUSED + (String(why || '').slice(0, 200) || 'no seat said why') } : p)));
}
/**
 * THE PLAYER HAS READ THAT A NEW STAKE IS A SECOND ONE: a press may lock it from here on. `said`: the words shown, `stakes`: the round's as they were then (stakesOf). Without that
 * sentence only one is noted beside which no press locks a second stake: refused by every seat, or of a round that has closed. One that still holds a press back is not.
 */
export function stakesTold(storage, roundIdHex, stakes, said) {
  const read = new Map(stakes.filter((l) => (l.who === 'tab' || l.unclear) && !l.told && !l.blocks && (said.includes(SECOND_STAKE) || l.row === 7 || l.roundClosed)).map((l) => [l.key, l]));
  return onLockRecord({ roundId: fromHex(roundIdHex) }, () => { for (const { key, state, record } of keptLocks(storage, roundIdHex)) { const l = read.get(key); if (l && (state !== 'committed' || l.row === 6) && record.told !== true && l.record.pressedMs === record.pressedMs) putRoomy(storage, key, JSON.stringify({ ...record, told: l.toldTo })); } });
}
/** THE PLAYER READS THAT THIS ORDER IS IN: a next one is a second stake, and no press is held back to say so. */
export const orderTold = (storage, roundIdHex, entryHex) => onLockRecord({ roundId: fromHex(roundIdHex) }, () => { const l = keptLocks(storage, roundIdHex).find((x) => x.record.entry === entryHex); if (l && l.record.told !== true) putRoomy(storage, l.key, JSON.stringify({ ...l.record, told: true })); });
/** THIS ENTRY GOES ON WITHOUT A PRESS, after a reload: noted on its lock (`alone`) with its round's start and end, as the player may not know of it. */
export const goesOnAlone = (storage, roundIdHex, { key }, { startMs, endMs }) => noteAlone(storage, roundIdHex, key, { startMs: Number(startMs), endMs: Number(endMs) });
const noteAlone = (storage, roundIdHex, key, more) => onLockRecord({ roundId: fromHex(roundIdHex) }, () => { const r = JSON.parse(storage.getItem(key) || 'null'); if (r) putRoomy(storage, key, JSON.stringify({ ...r, alone: { ...r.alone, ...more } })); });
/** The presses whose round is long over, with their keys and salts: of every record, also one whose stake is back already. */
export async function dropOldPresses(storage, nowMs) {
  for (const k of storageKeys(storage)) {
    const round = /^arena\.lock\.(?:saved|intent|orphan)\.([0-9a-f]{64})\./.exec(k), old = () => { const r = JSON.parse(storage.getItem(k)); return r && [r.press, r.orderKey].some((x) => x && x.untilMs > 0 && x.untilMs < nowMs) ? r : null; };
    // a round some tab is in has its turn at the next sweep
    try { if (round && old()) await onLockRecord({ roundId: fromHex(round[1]) }, () => { const r = old(); if (r) storage.setItem(k, JSON.stringify({ ...r, press: undefined, orderKey: undefined })); }, { wait: false }); } catch { /* as it was */ }
  }
}

/**
 * THE ENTRY THAT GOES OUT UNDER A LOCK, NAMED ON IT BEFORE THE FIRST POST: its bytes are written into the lock's record with its press, in one step no other tab is in.
 * One named before is the one that goes out, never this one. Throws when the record holds another lock by now, or another tab's entry of another press.
 * `again(yes)`: was it named before, so that it may be out already? Whoever sends it then did not make it.
 */
export function entryToSend(storage, who, { entry, lock, press, again = () => {} }) {
  // the lock this tab holds and the one the entry was made for are one, and bindLockEntry looks that it is the record's
  const ofLock = (e) => { const a = e.stakeLockOutpoint, b = lock && lock.outpoint; if (a && b && (toHex(a.txid) !== toHex(b.txid) || String(a.outIdx) !== String(b.outIdx))) throw new Error('this entry was made for an earlier stake lock of this round: it is not sent'); return e; };
  return onLockRecord(who, () => {
    const { state, record } = lockRecordOf(storage, who);
    const named = record && (record.entry || record.committedTo), kept = named && record.press && record.press.entry; again(!!named);
    if (named && kept && named !== toHex(entryId(entry))) {
      const first = decodeEntryContract(fromHex(kept));
      if (toHex(entryId(first)) === named && record.press.choice === press.choice && record.press.key === press.key && record.press.salt === press.salt) return ofLock(first);
    }
    ofLock(entry);
    if (state !== 'none' && state !== 'intent') bindLockEntry(storage, { ...who, entryId: entryId(entry), outpoint: entry.stakeLockOutpoint || (lock && lock.outpoint), press: { ...press, sent: undefined, entry: toHex(encodeEntryContract(entry)) } });
    return entry;
  });
}

const pressNaming = (storage, who, eid) => { const { key, record } = lockRecordOf(storage, who), named = record && (record.entry || record.committedTo); return named && named === toHex(eid) && record.press ? { key, record } : null; };
/** The player's signature kept with the bytes of entry `eid`: '' = it needs none, undefined = the page was gone before the wallet answered. */
export const keptPlayerSig = (storage, who, eid) => { const at = pressNaming(storage, who, eid), sig = at && at.record.press.playerSig; return typeof sig === 'string' ? sig : undefined; };
/**
 * THE PLAYER'S SIGNATURE OF THE ENTRY THAT GOES OUT UNDER A LOCK, kept beside its bytes before the first post (kanban #7814): the entry sent again after a reload carries the
 * same one, and only bytes the wallet has not answered for yet are signed once more. `sign` answers the session key's `proof` with it behind; `more`: { order, draw, version }.
 */
export async function signedOnce(storage, who, { entry, proof, ...more }, sign) {
  const eid = entryId(entry), had = proof ? keptPlayerSig(storage, who, eid) : undefined;
  if (had !== undefined) return proof + had;
  const signed = await sign();
  if (proof) await onLockRecord(who, () => { const at = pressNaming(storage, who, eid); if (at) putRoomy(storage, at.key, JSON.stringify({ ...at.record, press: { ...at.record.press, ...more, playerSig: signed.slice(proof.length) } })); })
    .catch((e) => console.warn(`[arena] #7814 the signature is not kept with the entry: ${e && e.message}`));   // it is signed once more then
  return signed;
}

/**
 * AN ORDER THE PAGE SAID IS NOT PLACED STAYS CANCELLED (kanban #7814, model spec/tla/cancelled-stays): the word of it, which the page that said it keeps in its own tab, stands on
 * its lock's record too (`givenUp`: { round, index, why, closeMs, state }), where every tab of this browser reads it. No tab sends that entry again and no late yes counts for it;
 * a tab opened later goes on with its cancel. The press goes in the same write and only the order's key stays: the record gets smaller, so a full browser takes it, and no tab has anything
 * left to send. Without the seats' addresses (`nodes`), which can be longer than the press: another tab asks the round's own seats. Written in one step no other tab is in. It says 'open' once; the later words come only while it is there, as an order that traded has none.
 */
export function giveUpOrder(storage, entryHex, word) {
  return onLockRecord({ roundId: fromHex(word.round) }, () => {
    const l = keptLocks(storage, word.round).find((x) => x.record.entry === entryHex), was = l && l.record.givenUp;
    if (!l || l.record.traded || (word.state === 'open' ? !!was : !was)) return false;
    putRoomy(storage, l.key, JSON.stringify({ ...l.record, ...orderKeyLeft(l.record), givenUp: { ...word, nodes: [] } })); return true;
  });
}
/** Its books say that it traded before its cancel: the word goes, and the order is in. */
export function orderTraded(storage, roundIdHex, entryHex) {
  return onLockRecord({ roundId: fromHex(roundIdHex) }, () => {
    const l = keptLocks(storage, roundIdHex).find((x) => x.record.entry === entryHex); if (!l || !l.record.givenUp) return false;
    putRoomy(storage, l.key, JSON.stringify({ ...l.record, givenUp: undefined, traded: true, told: true }));
    if (l.state !== 'orphan') markLockCommitted(storage, { roundId: fromHex(roundIdHex), playerPubkey: fromHex(l.player16), entryId: fromHex(entryHex) });   // the record's key has the player's first 16 characters
    return true;
  });
}
/**
 * AN ORDER REFUSED BEFORE ITS ENTRY WAS NAMED ON ITS LOCK: nothing of it was sent, so its press alone goes, and the lock is there for the next one. `pressedMs`: only this press's own
 * lock. Answers the entry when one was named meanwhile: that one is given up instead.
 */
export function dropPress(storage, { pressedMs, ...who }) {
  return onLockRecord(who, () => {
    const { key, record } = lockRecordOf(storage, who); if (!record || record.pressedMs !== pressedMs) return null;
    if (!record.entry && record.press) putRoomy(storage, key, JSON.stringify({ ...record, press: undefined }));
    return record.entry || null;
  });
}
/** The key an order is cancelled and sold with, off its lock's record: with its press, and by itself once it is in. */
export const orderKeyOn = (record) => (record.press && record.press.key) || (record.orderKey && record.orderKey.key) || null;
/** Was this entry given up? Read in the very step that sends something of it, with nothing awaited in between. */
export const orderGivenUp = (storage, who, entry) => { const { record } = lockRecordOf(storage, who); return !!(record && record.givenUp && record.entry === toHex(entryId(entry))); };
/** Every order of this browser that was given up and is not settled, of all rounds: [{ entry, word }]. */
export function ordersGivenUp(storage) {
  const rounds = new Set(storageKeys(storage).map((k) => (/^arena\.lock\.saved\.([0-9a-f]{64})\./.exec(k) || [])[1]).filter(Boolean));
  return [...rounds].flatMap((round) => keptLocks(storage, round)).filter((l) => l.record.givenUp && l.record.entry && l.record.givenUp.state !== 'back').map((l) => ({ entry: l.record.entry, word: l.record.givenUp }));
}
