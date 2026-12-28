// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PLAYER WHOSE STAKE IS LOCKED COMES BACK TO THE ROUND (kanban #7814): the press is kept with its lock's own record (page-lock.js), from the intent on, with the
// entry as it was built before the lock. The page reads it here and goes on; it makes no second stake and no entry of another kind. Model: spec/tla/way-back.
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import { bindLockEntry, changeKeptPress, keptLocks, lockIntentOf, lockRecordOf, onLockRecord, putRoomy, storageKeys } from './page-lock.js';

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

/**
 * THE KEPT LOCKS OF A ROUND A PAGE WITH NO PRESS GOES ON WITH, whatever their order number: not refused, not given back, not entered.
 * Each { player16, state, press }: `press.sent` when its bytes are the entry named on the lock; one kept by an older page has no press,
 * and one whose entry the seats refused (`press.over`) is only told.
 */
export function openLocks(storage, roundIdHex) {
  return keptLocks(storage, roundIdHex).filter((l) => l.state === 'submitted' || l.state === 'accepted')
    .map(({ player16, state, record: { press, entry } }) => ({ player16, state, press: press ? { ...press, sent: !!entry && idOf(press.entry) === entry } : null }));
}
const idOf = (hex) => { try { return toHex(entryId(decodeEntryContract(fromHex(hex)))); } catch { return null; } };
/** This join's record of its press (entry-before-lock.js joinPress) with the choice a kept one was made of. */
export const pressBack = (press, { way, own }) => ({ ...press, asked: null, hiding: null, chosen: null, ...(own ? { [CHOICE_OF[way]]: { ...own } } : {}) });
const CHOICE_OF = { asked: 'asked', move: 'hiding', pick: 'chosen' };
/** The newest press of this player, kept with the lock that is out already; not over one whose entry went out. */
export function takePress(storage, { roundId, playerPubkey }, press) {
  const { state, record, key } = lockRecordOf(storage, { roundId, playerPubkey });
  if ((state === 'submitted' || state === 'accepted') && !record.entry) putRoomy(storage, key, JSON.stringify({ ...record, press }));
}
/** Every seat that was asked refused this entry: the press of the lock it is named on is over, and its key and salt go. Not that of a newer lock (kanban #1584). */
export function pressRefused(storage, roundIdHex, entry, why) {
  const id = toHex(entryId(entry));
  return changeKeptPress(storage, roundIdHex, (p, l) => (l.entry === id ? { ...p, key: null, salt: null, over: 'the seats refused your entry: ' + (why || 'no seat said why') } : p));
}
/** The presses whose round is long over, with their keys and salts: of every record, also one whose stake is back already. */
export function dropOldPresses(storage, nowMs) {
  for (const k of storageKeys(storage).filter((x) => /^arena\.lock\.(?:saved|intent|orphan)\./.test(x))) {
    try { const r = JSON.parse(storage.getItem(k)); if (r.press && r.press.untilMs > 0 && r.press.untilMs < nowMs) storage.setItem(k, JSON.stringify({ ...r, press: undefined })); } catch { /* as it was */ }
  }
}

/** Why a kept press can no longer go in, or null. Nothing is built anew for its lock: the stake comes back. */
export function pressPast(press, { nowMs, closeMs }) {
  const end = press && press.own ? Number(press.own.orderExpiryMs) || 0 : 0;
  if (press && press.over) return press.over;
  if (end && nowMs >= end) return 'your order ended before it went in';
  return Number(closeMs) > 0 && nowMs > Number(closeMs) ? 'the entry closed before yours went in' : null;
}

/**
 * THE ENTRY THAT GOES OUT UNDER A LOCK, NAMED ON IT BEFORE THE FIRST POST: its bytes are written into the lock's record with its press, in one step no other tab is in.
 * One named before is the one that goes out, never this one. Throws when the record holds another lock by now, or another tab's entry of another press.
 */
export function entryToSend(storage, who, { entry, lock, press }) {
  // the lock this tab holds and the one the entry was made for are one, and bindLockEntry looks that it is the record's
  const ofLock = (e) => { const a = e.stakeLockOutpoint, b = lock && lock.outpoint; if (a && b && (toHex(a.txid) !== toHex(b.txid) || String(a.outIdx) !== String(b.outIdx))) throw new Error('this entry was made for an earlier stake lock of this round: it is not sent'); return e; };
  return onLockRecord(who, () => {
    const { state, record } = lockRecordOf(storage, who);
    const named = record && (record.entry || record.committedTo), kept = named && record.press && record.press.entry;
    if (named && kept && named !== toHex(entryId(entry))) {
      const first = decodeEntryContract(fromHex(kept));
      if (toHex(entryId(first)) === named && record.press.choice === press.choice && record.press.key === press.key && record.press.salt === press.salt) return ofLock(first);
    }
    ofLock(entry);
    if (state !== 'none' && state !== 'intent') bindLockEntry(storage, { ...who, entryId: entryId(entry), outpoint: entry.stakeLockOutpoint || (lock && lock.outpoint), press: { ...press, sent: undefined, entry: toHex(encodeEntryContract(entry)) } });
    return entry;
  });
}

/** A hand-over to the guardians that a closed page left without an answer, and that no wallet can find again (page-lock.js: an Arena lock's submission has no tag, and an intent of an older page does not say so). */
export function lockUnsure(storage, who, round) {
  const r = ['intent', 'refused'].includes(lockRecordOf(storage, who).state) && lockIntentOf(storage, who);
  return !!r && (isUnsure({ state: 'intent', record: r }) || (!(Number(r.v) >= 4) && !r.failed && !r.txid && namedClaims(round)));
}
const isUnsure = ({ state, record: r }) => state === 'intent' && !!(r.submitting && r.untagged) && !r.failed && !r.txid;

const DAY_BLOCKS = 144;
const inAbout = (blocks) => (!(blocks > 0) ? '' : blocks >= 1.5 * DAY_BLOCKS ? `, in about ${Math.round(blocks / DAY_BLOCKS)} days` : blocks > DAY_BLOCKS / 2 ? ', in about a day' : `, in about ${Math.max(1, Math.round(blocks / 6))} h`);
// said of this round's stake: "Nothing was locked, your sats stay in your wallet." with what joins it to the reason before it
const NOTHING = /(^|[\s.:;,-]*(?:\band\s+)?)\bnothing (?:new )?(?:was|is) (?:locked|staked|paid|taken)\b[^.]*(\.|$)/gi;
/**
 * MAY A PLAYER READ THAT NOTHING WAS LOCKED: the one place that decides it and gives the words (kanban #7814). `said` is what the page was about to say; while this browser
 * holds a stake of the round, whatever its order number, what `said` says of nothing being locked, staked, paid or taken is replaced by what became of that stake, and the
 * rest stands. Without `said`: that stake's words alone. `height`: a block height of about now, for when it comes back.
 */
export function stakeWords(storage, roundIdHex, said = '', { height = 0 } = {}) {
  const words = String(said || ''); if (words && !words.match(NOTHING)) return words;
  const all = keptLocks(storage, roundIdHex), lost = all.filter((l) => l.state === 'intent'), sure = all.filter((l) => ['submitted', 'accepted', 'committed'].includes(l.state));
  if (!all.length) return words;
  const open = sure.filter((l) => l.state !== 'committed'), ends = Math.max(...open.map((l) => Number(l.record.fields && l.record.fields.expiration) || 0));
  const earlier = sure.length && all.length > sure.length ? '. An earlier stake was sent for this round too, and nobody could tell whether it went through. If it did, it comes back to your wallet when its lock expires' : '';
  const stake = !sure.length && !lost.length
    ? 'An earlier stake for this round was sent, and the federation did not show it when this page asked. If it went through after all, it comes back to your wallet when its lock expires'
    : !sure.length
    ? 'This page was closed or reloaded while your stake was being locked, and nobody can tell yet whether it went through. ' + (lost.some(isUnsure) ? 'No other stake is made for this round. ' : '') + 'If it went through, it comes back to your wallet when its lock expires'
    : !open.length ? 'Your stake for this round went in with your entry, and no other one was made now'
    : `A stake of yours for this round is locked already, and no other one was made now. If the round does not take it, it comes back to your wallet by itself, at the latest when its lock expires${Number(height) > 0 ? inAbout(ends - Number(height)) : ''}`;
  let once = false;
  return (words || 'Nothing was locked').replace(NOTHING, (_, before, end) => { if (once) return end; once = true; return (before ? '. ' : '') + stake + earlier + end; }).trim();
}
