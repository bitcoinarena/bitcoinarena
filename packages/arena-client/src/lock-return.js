// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN THE PAGE ASKS FOR A LOCK BACK (kanban #7819). The seats send back a refused lock, and the lock of an entry they hold no claim for, only on the signature of
// the key it returns to (return-ask.js), and once a return is begun no entry takes that lock any more. So the page signs for a lock its own record holds, never for
// one a seat names; not while its own join with that lock runs, in any tab; and not while a seat holds the entry and the round still takes locks.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { returnAskDigest } from '../../arena-protocol/src/return-ask.js';
import { isLateJoinRound, lateJoinLastEntryMs } from './late-join.js';

/** How long after its last entry a round's seats may still take a lock: their grace of 15 s, and as much again for a device whose clock runs ahead. */
export const LOCKS_TAKEN_GRACE_MS = 30000;
/** A join is over this long after its entry was named in the lock: the page has handed the locks to the seats by then, or stopped (client.js LOCK_HAND_MS). */
export const JOIN_NAMED_MS = 120000;

/** A market round: the seats hand an untraded order's locks on to each other after the close, and a seat that began a return takes that lock no more. So no return of
 *  a market round is asked between its close and this long after it (kanban #6087). */
export const MARKET_RETURN_AFTER_MS = 300000;

/** The instant from which the seats take no lock for this round any more. */
export const locksTakenUntilMs = (round) => (isLateJoinRound(round) ? lateJoinLastEntryMs(round) : Number(round.entryCloseMs)) + LOCKS_TAKEN_GRACE_MS;

const isMarketRound = (round) => round.simCoreHash instanceof Uint8Array && round.simCoreHash.every((b) => b === 0);   // it names no game code

/** Do the seats of this market round still hand its locks on? Always false in any other round. */
export const handingOn = (round, nowMs) => isMarketRound(round) && nowMs >= Number(round.entryCloseMs) && nowMs < Number(round.entryCloseMs) + MARKET_RETURN_AFTER_MS;

const joinNameOf = ({ roundId, playerPubkey }) => `arena.join.${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;
const joinsHere = new Map();   // name -> the joins of this tab that run
const tabLocks = () => { const l = typeof navigator !== 'undefined' && navigator ? navigator.locks : null; return l && typeof l.request === 'function' && typeof l.query === 'function' ? l : null; };

/** This tab joins with the player's lock until `over()` says so. Every tab of the browser sees it; a closed or reloaded tab's ends with it. */
export function holdJoin(who, over, { everyMs = 500, locks = tabLocks() } = {}) {
  const name = joinNameOf(who);
  joinsHere.set(name, (joinsHere.get(name) || 0) + 1);
  const ends = (async () => { while (!over()) await new Promise((r) => setTimeout(r, everyMs)); })().finally(() => {
    const left = joinsHere.get(name) - 1;
    if (left) joinsHere.set(name, left); else joinsHere.delete(name);
  });
  if (locks) locks.request(name, { mode: 'shared' }, () => ends).catch(() => { /* this tab's own mark stands */ });
  return ends;
}

/** Does a join with that player's lock run in any tab? A browser without tab locks knows only this tab's. */
export async function joinRuns(who, { locks = tabLocks() } = {}) {
  const name = joinNameOf(who);
  if (joinsHere.has(name)) return true;
  if (!locks) return false;
  const { held = [], pending = [] } = await locks.query();
  return [...held, ...pending].some((l) => l.name === name);
}

/** `over` for holdJoin: the join was refused, its entry was named JOIN_NAMED_MS ago, or the round takes no lock any more. `entryOf`: the entry the kept lock names. */
export function joinOver({ round, refused, entryOf, now = Date.now }) {
  let namedMs = null;
  return () => {
    if (refused() || now() >= locksTakenUntilMs(round)) return true;
    if (namedMs === null && entryOf()) namedMs = now();
    return namedMs !== null && now() - namedMs >= JOIN_NAMED_MS;
  };
}

/**
 * THE PAGE'S ASK for one round's locks: { closed() -> the round takes no lock any more, resting() -> nothing of it is asked for now, may() -> is it time, sign(lockId, lock) -> the signature in hex, or null }.
 * `own()`: the locks of the page's record [{ outpoint, fields }]; `held()`: does a seat hold the entry they name; `joining`: a join runs that this origin cannot see.
 */
export function returnAsker({ round, roundId, player, curve, own, held, joining = false, now = Date.now, locks }) {
  let time = null, mine = null;
  const same = (a, b) => toHex(a.outpoint.txid) === toHex(b.outpoint.txid) && BigInt(a.outpoint.outIdx) === BigInt(b.outpoint.outIdx)
    && JSON.stringify(lockFieldsToJson(a.fields)) === JSON.stringify(lockFieldsToJson(b.fields));
  const closed = () => now() >= locksTakenUntilMs(round);
  const may = () => (time = time || (async () => !joining && !(await joinRuns({ roundId, playerPubkey: player.pubkey }, locks === undefined ? {} : { locks }))
    && ((closed() && !handingOn(round, now())) || !(await held())))());
  return {
    closed,
    resting: () => handingOn(round, now()),
    may,
    async sign(lockId, lock) {
      if (!/^[0-9a-f]{64}$/i.test(String(lockId))) return null;
      mine = mine || await own();
      const kept = mine.find((l) => same(l, lock));
      if (!kept || handingOn(round, now()) || !(await may())) return null;
      return toHex(curve.signSchnorr(returnAskDigest({ networkId: round.networkId, roundId, lockId: fromHex(lockId), outpoint: kept.outpoint, fields: kept.fields }), player.secret));
    },
  };
}
