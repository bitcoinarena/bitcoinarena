// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THIS BROWSER KNOWS OF A ROUND'S STAKES, AND WHETHER THEY CAN BE COLLECTED HERE (kanban #7814): asked before anything is said or done about a stake. The only
// reader of the kept locks' states, and it writes nothing; the words come from its answer alone. Model: spec/tla/way-back
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { STAKE_CHECKED, STAKE_OUT, STAKE_UNFINISHED, STILL_PLACED, firstChoiceSaid, keptLocks, keptStakeMsat, storageKeys } from './page-lock.js';

/** How long a stake that is not settled shuts out another one, from its press on: a market runs for days, and one lost answer must not keep a player out that long. */
export const STAKE_FIND_MS = 600000;

/**
 * WHOSE A KEPT STAKE IS, the one place that says it (kanban #7814): { who, order, ask, unclear }.
 * `owner`: { wallet, order, framed } as the record, or its collect note, names it; null where neither does, as in every record of a page before 2.0's. `order`: the number under which a key the
 * wallet here plays the round with is the very key of the record; undefined where none is. `frame`: the wallet's frame is on, and makes those keys. `tab16`, `kept16`: as in stakesOf.
 * 1. The key matches: it is this player's ('tab'), whatever the record names.
 * 2. Else whom the record names: this tab's wallet or, with the frame on, one it signs for ('tab'); 'frame' with it off; a wallet kept here ('kept'); any other ('away').
 * 3. Nobody named and no key matches: 'away' and `unclear`. Nobody can say that it is NOT this player's, so none is locked beside it before the player has read that it is a second one.
 * `ask`: only the wallet that handed a stake on knows what became of it; another one's "I know of none" would close it for good. So the wallet of this tab is asked where the record names it, as
 * one of the frame where the frame is on, or, nobody named, where the keys are its own: never with the frame on.
 */
export function stakeOwner({ owner = null, order, frame = false, tab16 = null, kept16 = [] }) {
  const wallet = (owner && owner.wallet) || null, framed = !!(owner && owner.framed), found = order !== undefined, here = !!wallet && wallet === tab16;
  return { who: found || (here && !framed) ? 'tab' : !wallet ? 'away' : framed ? (frame ? 'tab' : 'frame') : kept16.includes(wallet) ? 'kept' : 'away',
    order: Number(found ? order : owner && owner.order) || 0, ask: wallet ? here && framed === frame : !frame, unclear: !found && !wallet, framed };
}
/**
 * Each kept stake of a round, the clearest first: { key, player16, order, stakeMsat, row, closed, may, blocks, who, collect, press, record }.
 * `row`: 2 handed to the guardians, no answer; 3 its transaction known, their answer open; 4 locked, its entry not sent; 5 its entry sent, not noted as in; 6 in;
 *   7 refused by every seat; 8 an older page's lock, no press kept; 9 an order's not found out in STAKE_FIND_MS, or one an older page put aside: another number may be locked. None at all is a round with no stake of this browser.
 * `may`: 'find' ask for it, 'send' hand its entry in, 'ask' the seats whether it is in, 'choose' again on this lock, 'new' a press may lock another one, 'wait', 'none'.
 * `dead`: its order was said to be not placed (kept-press.js giveUpOrder), so nobody sends it again: 'open' its cancel is on its way, 'back' the round's books show it, 'let go' it ended without proof.
 * Until it is not 'open' any more it holds the next one back as before, STAKE_FIND_MS at most.
 * `ask`, `unclear`, `framed` (made through the wallet frame): stakeOwner's. `told`: the player has read that a stake beside it is a second one; what the page of another wallet showed of an unclear one does not count (`toldTo`).
 * `shut`: nobody can tell what became of it, or it cannot be gone on with: this browser pays no more with its key (kanban #7782).
 * `doubt`: whether it went out is not known, and asking may still tell (takeUpStake).
 * `blocks`: no other stake is locked for this round beside it. `press.sent`: its bytes are the entry named on the lock.
 * `tab16`, `kept16`: the first 16 characters of the wallet signed in here and of the others kept here; `frame`: whether the wallet's frame is connected;
 * `closeMs`: the last moment an entry can go in, else as the record has it; `oneEntry`: the round takes one entry from a player;
 * `ownKeys`: of the keys the wallet here plays the round with, the first 16 characters and their order number, for an older page's record, which names no wallet and no number.
 */
export function stakesOf(storage, roundIdHex, { tab16 = null, kept16 = [], frame = false, nowMs = Date.now(), closeMs = 0, oneEntry = false, ownKeys = {} } = {}) {
  const notes = collectNotes(storage, roundIdHex);
  const all = keptLocks(storage, roundIdHex).map(({ key, player16, state, record }) => {
    const press = record.press ? { ...record.press, sent: !!record.entry && idOf(record.press.entry) === record.entry } : null, at = record.outpoint ? `${record.outpoint.txid}:${record.outpoint.outIdx}` : null;
    const { who, order, ask, unclear, framed } = stakeOwner({ owner: record.owner || notes.find((n) => at && n.at === at), order: ownKeys[player16], frame, tab16, kept16 }), own = Number(press && press.own && press.own.orderExpiryMs) || 0;
    const end = Number(closeMs) || Number(record.closeMs) || 0, roundClosed = end > 0 && nowMs > end, closed = roundClosed || (own > 0 && nowMs >= own);
    const late = nowMs - (Number(record.pressedMs || record.atMs) || 0) > STAKE_FIND_MS;
    // a lock whose amount cannot be read is gone on with by nobody: no order goes out on it as if it had the right one
    const known = rowOf(state, record), stakeMsat = keptStakeMsat(record), row = (known <= 3 && state === 'intent' && late && !oneEntry) || (stakeMsat === null && state !== 'intent' && [3, 4, 5, 8].includes(known)) ? 9 : known, toldTo = unclear ? tab16 || 'none' : true, shut = state === 'intent' && !!record.closed, dead = (record.givenUp && String(record.givenUp.state || 'open')) || null;
    return { key, player16, order, framed, stakeMsat, row, ask, unclear, toldTo, told: record.told === true || record.told === toldTo || dead === 'back', closed, roundClosed, press, record, who, collect: who === 'tab' || who === 'kept', shut, doubt: state === 'intent' && !shut, dead, blocks: who === 'tab' && (!dead || dead === 'open') && (row <= 5 || row === 8) && !closed && (!late || oneEntry),
      may: row === 6 ? 'none' : who !== 'tab' || dead ? 'wait' : row === 9 ? (roundClosed || oneEntry ? 'wait' : 'new') : state === 'intent' ? (shut ? 'wait' : 'find') : row === 7 ? 'wait'
        : row === 8 ? (closed || record.entry ? 'wait' : 'choose') : !closed ? 'send' : row === 5 ? 'ask' : 'wait' };
  }).sort((a, b) => RANK.indexOf(a.row) - RANK.indexOf(b.row));
  // `second`: not settled, or in and the player has not read so, and a press may lock another one beside it now
  const held = all.some((l) => l.blocks);
  return all.map((l) => ({ ...l, second: !held && !l.roundClosed && (l.row !== 6 || (!oneEntry && !l.told)) && l.row !== 7 && l.dead !== 'back' && (l.who === 'tab' || l.unclear || l.row === 9) }));
}
/** How the seats' refusal of a sent entry begins, as it is kept with its press (`press.over`). */
export const ENTRY_REFUSED = 'the seats refused your entry: ';
/** What the player reads before a press may lock a stake beside one that is not settled. */
export const SECOND_STAKE = 'A new one is a second stake.';
/** Said where the wallet frame signs no entry for a stake whose record names another tab's pocket: it signs only for the pocket that locked it, so trying again never helps. */
export const STAKE_ELSEWHERE = 'Your stake was locked in another tab, and this tab cannot send your entry for it. If that tab is still open, go on there. If not, the stake comes back to your wallet once its lock has ended, while Arena is open here.';
/**
 * WHAT A FURTHER ORDER OF THE ROUND WAITS FOR: null once none of `stakes` (stakesOf) holds it back, else { press, shut, doneMs, ofMs } of the one whose time runs longest.
 */
export function stakeWait(stakes, nowMs = Date.now()) {
  const all = stakes.filter((l) => l.blocks && l.may !== 'choose').map((l) => ({ press: l.press, shut: l.shut, doneMs: Math.max(0, nowMs - (Number(l.record.pressedMs || l.record.atMs) || 0)), ofMs: STAKE_FIND_MS }));
  return all.sort((a, b) => a.doneMs - b.doneMs)[0] || null;
}
/**
 * THE RUN A TILE HAS ALREADY PAID FOR (kanban #8107): asked before the tile picks a round, so that no second stake goes into a later one while the first
 * is out. `rows`: the tile's paid rows of this stake that can still be entered; `target`: the round picked in the list, or none; `stakesAt`: stakesOf of a
 * round; `joinNow`: the page's join as it stands; `ask(id, row)`: goes on with it; `asked`: the page's own memory, one try per round that did not work.
 * null: none, the tile picks. { failed: id }: it was tried and did not work, the tile picks and says what became of it. { id }: taken, nothing else is joined.
 * `elsewhere`: the round another tab of this browser plays (not taken from here); `answered`: the last join's answer, { code, round }.
 * `held`: the open paid rows of this stake the list knows. A kept one that is not in `rows` (its seats not heard yet) gives { waits: id } on the first tap:
 * nothing is joined, the tile says it; the next tap gets { failed: id }. Said while a tap waits it counts as well: the player has to tap in any case. A round he went Back from is said like any other. `left`: the rounds the player went Back from.
 */
export function takeKeptRun({ asked, rows, held = [], left, target, stakesAt, joinNow, ask, elsewhere, answered }) {
  let there = null;
  try { there = elsewhere ? elsewhere() : null; } catch (e) { console.warn('[arena] #8107 the round of the other tab could not be read: ' + (e && e.message ? e.message : e)); }
  const last = () => (answered ? answered() : null);
  const says = (a, id, codes) => !!a && a.round === id && codes.includes(a.code);
  const kept = (id) => {
    if (!id || id === there || (target && target !== id)) return false;
    try { return stakesAt(id).some((l) => l.who === 'tab' && !!l.press && l.press.way === 'run' && !l.closed && !l.shut && ['send', 'find', 'ask', 'choose'].includes(l.may)); } catch (e) { console.warn('[arena] #8107 the kept stake of round ' + String(id).slice(0, 8) + ' could not be read: ' + (e && e.message ? e.message : e)); return false; }
  };
  const going = joinNow();
  // its own join, by the round's address or an earlier tap, has it
  const gone = (id) => !!left && left.has(id);
  if (going && /^(joining|joined|hosted)$/.test(going.state) && !(going.state === 'hosted' && gone(going.round)) && kept(going.round)) return { id: going.round, row: rows.find((r) => r.id === going.round) || null, running: true };
  const soonest = (list) => [...list].sort((a, b) => Number(a.entryCloseMs) - Number(b.entryCloseMs)).filter((r) => kept(r.id));
  const row = soonest(rows)[0];
  if (!row) {
    // a kept round the list does not offer at this moment: said once before anything else is paid, never for good
    const off = soonest(held.filter((h) => !rows.some((r) => r.id === h.id))), untold = off.find((r) => !asked.has('held ' + r.id));
    if (!untold) return off.length ? { failed: off[0].id } : null;
    asked.set('held ' + untold.id, true);
    return { waits: untold.id };
  }
  const had = asked.get(row.id), refused = (j) => !!j && j.round === row.id && j.state === 'refused';
  if (had) {
    if (had.busy) return { id: row.id, row, running: true };   // asked from inside its own join: not twice
    // a join that started and was then refused for another tab only is asked again
    if (had.failed || (!says(last(), row.id, ['elsewhere']) && (refused(had.join) || refused(going)))) { had.failed = true; return { failed: row.id }; }
  }
  const mine = { busy: true };
  asked.set(row.id, mine);
  const before = last(), took = ask(row.id, row), now = last();
  // a no that passes by itself is not a try: the next tap asks for this round again and pays no other
  if (now !== before && says(now, row.id, PASSING_NOES)) { asked.delete(row.id); return { id: row.id, row }; }
  mine.busy = false; mine.failed = took === false; mine.join = joinNow();
  return { id: row.id, row };
}
/** The join's answer codes that say "not now": another join is going, another tab plays a paid round, another choice for this round is being placed, another entry of this tab is being checked, a head-to-head move is to be taken back. */
const PASSING_NOES = ['busy', 'elsewhere', 'still-placed', 'entry-waiting', 'move-hidden'];
const idOf = (hex) => { try { return toHex(entryId(decodeEntryContract(fromHex(hex)))); } catch { return null; } };
const RANK = [5, 4, 3, 8, 7, 6, 2, 9];
const rowOf = (state, r) => (state === 'committed' && !r.givenUp ? 6 : state === 'orphan' ? 9 : state === 'intent' ? (r.txid ? 3 : 2) : !r.press ? 8 : r.press.over ? 7 : r.entry ? 5 : state === 'submitted' ? 3 : 4);
/** What the collect records of the round say of whose lock is whose: an older page's lock names no wallet itself. */
function collectNotes(storage, roundIdHex) {
  const start = `arena.collect.${String(roundIdHex).toLowerCase()}.`;
  return storageKeys(storage).filter((k) => k.startsWith(start)).map((k) => {
    try { const n = JSON.parse(storage.getItem(k)); return { at: n.stakeLock && n.stakeLock.outpoint, wallet: k.slice(start.length, start.length + 16), order: n.order || 0, framed: !!n.framed }; } catch { return {}; }
  });
}

const DAY_BLOCKS = 144;
const inAbout = (blocks) => (!(blocks > 0) ? '' : blocks >= 1.5 * DAY_BLOCKS ? `, in about ${Math.round(blocks / DAY_BLOCKS)} days` : blocks > DAY_BLOCKS / 2 ? ', in about a day' : `, in about ${Math.max(1, Math.round(blocks / 6))} h`);
const dot = (s) => { const t = String(s).trim().replace(/\.+$/, ''); return t.charAt(0).toUpperCase() + t.slice(1) + '.'; };
const ENDS = {
  tab: (when) => `If the round does not take it, it comes back to your wallet while Arena is open in this browser, at the latest once its lock has expired${when}.`,
  kept: (when) => `If the round does not take it, it comes back to the wallet you staked with while Arena is open in this browser, at the latest once its lock has expired${when}.`,
  away: () => 'Only the wallet you staked with can collect it: sign in with it here.',
  frame: () => 'It comes back once your wallet is connected here again.',
};
const KNOWN = {
  2: (l) => (l.shut ? STAKE_UNFINISHED : l.who === 'tab' ? dot(STAKE_CHECKED) : 'This page closed while your stake was being locked, and nobody can tell whether it went through. No other stake was made now.'),
  4: (l) => (!l.closed ? 'Your stake is locked, and your entry is going in.' : 'The entry closed before yours went in.'),
  5: (l) => (!l.closed ? KNOWN[4](l) : 'Your entry was on its way, and this browser does not know whether it went in.'),
  6: () => 'Your stake went in with your entry.',
  7: (l) => dot(l.press.over),
  8: () => 'Your stake is locked already.',
  9: () => 'An earlier stake for this round may be locked, and this page could not find out.',
};
KNOWN[3] = (l) => (l.shut ? 'Your stake for this round went out, and this page can no longer enter it.' : l.may === 'find' ? 'Your stake was handed to the guardians, and this page does not know their answer yet.' : KNOWN[4](l));
// of a stake nobody can tell of, no way back is promised: it was measured that it does not always come back by itself
const DEAD = { open: 'Your earlier order was not placed, and it is being cancelled.', back: 'Your earlier order was not placed, and it is cancelled.', 'let go': 'Your earlier order was not placed, as far as this page knows.' };
const stakeSaid = (l, height) => (l.dead && l.row !== 7 ? DEAD[l.dead] || DEAD.open : l.unclear && l.row !== 6 && l.row !== 7 ? KNOWN[9]() : KNOWN[l.row](l)) + (l.unclear || l.row === 9 || l.row === 2 ? '' : ' No other stake was made now.' + (l.row === 6 ? '' : ' ' + ENDS[l.who](Number(height) > 0 ? inAbout((Number(l.record.fields && l.record.fields.expiration) || 0) - Number(height)) : '')));

// said of this round's stake: "Nothing was locked, your sats stay in your wallet." with what joins it to the reason before it
const NOTHING = /(^|[\s.:;,-]*(?:\band\s+)?)\bnothing (?:new )?(?:was|is) (?:locked|staked|paid|taken)\b(?! for this one)[^.]*(?:\.|$)/gi;
/**
 * THE WORDS ABOUT A ROUND'S STAKES, the one place that has them: `stakes` as stakesOf answers them, `said` what the page was about to say. What `said` says of nothing being
 * locked is replaced by what is known of the stakes, and the rest stands; without `said`, their words alone. `height`: a block height of about now
 */
export function stakeWords(stakes, said = '', { height = 0 } = {}) {
  const text = String(said || ''); if (!stakes.length) return text; if (text && !text.match(NOTHING)) return noTapAgain(text);
  if ([STAKE_CHECKED, STAKE_UNFINISHED].some((s) => text.toLowerCase().includes(s.toLowerCase()))) return noTapAgain(text);   // said of the earlier stake itself: nothing in it is replaced
  const [first, ...rest] = stakes, unknown = rest.find((l) => l.row === 9 || l.row === 2);
  const words = stakeSaid(first, height) + (unknown && first.row !== unknown.row ? ' ' + KNOWN[9]() : '') + (stakes.some((l) => l.second) ? ' ' + SECOND_STAKE : '');
  let once = false;
  return noTapAgain((text || 'Nothing was locked').replace(NOTHING, (_, before) => { if (once) return ''; once = true; return (before ? '. ' : '') + words; }).trim());
}

/**
 * Of an entry the page went on with by itself when the join broke off, wherever it did: before the entry was made, or after a seat had it. So it does not say whether it went out, and never "your
 * entry is going in", which the refused press beside it may just have said.
 */
export const ENTRY_NOT_FINISHED = 'This page could not finish your entry';
/**
 * Why the entry of the kept lock `l` did not go in as it went on by itself, with what is known of that stake behind it where `why` says nothing of one: no press asked for it, so the player
 * may not know that a stake is out. "Your entry is going in" is not said there: nothing sends it again before the page is opened anew.
 */
export function goneOnWords(l, why, { height = 0 } = {}) {
  if (refusalParts(why).stake) return why;
  const stake = stakeSaid(l, height); return l.row === 6 || l.row === 7 ? stake : dot(why) + ' ' + stake.replace(KNOWN[4]({ closed: false }), KNOWN[8]());
}

const roundClock = (ms) => new Date(Number(ms)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** Of an entry that went on by itself after a reload and is in: no press asked for it, so the player may not know. `startMs`: when its round starts. */
export const entryWentIn = ({ startMs = 0 } = {}, nowMs = Date.now()) => 'Your earlier entry went in. You are in that round.' + (startMs > 0 ? ` It start${startMs > nowMs ? 's' : 'ed'} at ${roundClock(startMs)}.` : '');

/** Whatever a text about a stake can begin with: asked of the rules above for every stake they tell apart, so that a sentence they get is known here by itself. */
const beginnings = () => [firstChoiceSaid(), firstChoiceSaid(' ').split(':')[0], STILL_PLACED, STAKE_CHECKED, STAKE_OUT, STAKE_ELSEWHERE, ...Object.values(DEAD), ...[true, false].flatMap((shut) => [true, false].flatMap((closed) => ['tab', 'away'].flatMap((who) => ['find', 'send']
  .flatMap((may) => Object.values(KNOWN).map((said) => said({ shut, closed, who, may, press: { over: ENTRY_REFUSED } }))))))].map((s) => s.replace(/\.$/, '').toLowerCase());
/** What a player reads of an order that did not go in, where the reason has no words of its own. */
export const ORDER_NOT_IN = 'This order did not go in.';
/**
 * A REFUSAL TAKEN APART, once and only here: { reason, stake }: why the press did not go in, and the stake's words from the first sentence about one on, '' without, less a "tap again" behind
 * them. No reason where these speak of the press as well. Whoever puts a refusal into other words does it with the reason alone: a player who does not read that a new stake is a second one makes it unknowing.
 */
export function refusalParts(text) {
  const t = String(text || ''), from = (sentences) => sentences.map((s) => t.toLowerCase().indexOf(s.replace(/\.$/, '').toLowerCase())).filter((i) => i >= 0), at = Math.min(...from(beginnings()));
  if (at === Infinity) return { reason: t, stake: '' };
  const ofThePress = from([firstChoiceSaid(), firstChoiceSaid(' ').split(':')[0], STILL_PLACED, STAKE_CHECKED, STAKE_OUT, STAKE_UNFINISHED]).includes(at);
  return { reason: ofThePress ? '' : t.slice(0, at).replace(/[\s.:;,-]+$/, ''), stake: dot(t.slice(at).replace(TAP_AGAIN, '.')) };
}
// "tap again" as a refusal ends with it; what the sentences about a stake say of it goes on otherwise and is none of these
const TAP_AGAIN = /[.\s]*\b(?:(?:Tap|Try)(?: PLAY)?|(?:Please|Tap to) try) again(?: to (?:play the next|sit at another) one)?(?:\.(?=\s|$)|$)/g;
/** `text` without its "tap again" where it holds a stake's words: beside a stake on its way that asks the player for a second order. Any other text stays as it is. */
export const noTapAgain = (text) => (refusalParts(text).stake ? text.replace(TAP_AGAIN, '.') : text);

/** A lost round with another stake of the player beside the one that was played (lookOwed's `lostBeside`): `msat` of it comes back, or is `back`; `block`: its lock's expiry. */
export function lostWords(msat, { back = false, block = 0 } = {}) {
  const sats = (BigInt(msat || 0) / 1000n).toLocaleString('en-US');
  return `You lost this round: no payout, the stake went to the round\u2019s pool. Another stake of ${sats} sat, which the round did not take, `
    + (back ? 'came back to your wallet.' : `comes back to your wallet${Number(block) > 0 ? `, at the latest from block ${block}` : ''}.`);
}
