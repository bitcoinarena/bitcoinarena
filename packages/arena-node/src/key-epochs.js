// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A SEAT OPENS OR JOINS A COMMITTEE'S NEXT CLAIM-KEY EPOCH (kanban #4450, spec ruling #4450 comment 13470; kanban #6202, ruling 22024).
//
// Live (#4449, 2026-12-05 from 15:38Z): the paid RPS table's claim key had been made with five holders at threshold five, and one of them
// (an outside node) answered 500 for good - every paid entry failed "claim key confirmed by only 4 of 5", and without that share the key
// could sign nothing. The ruling:
//  1. a claim key carries an epoch per scope (the committee); the first key is epoch 0;
//  2. a seated member that for 30 minutes cannot gather threshold attestations of the scope's current key (from its holders, by GET
//     /claim-key) opens the next epoch: a new claim-key DKG by the attempt rules among the scope's seated members, D = its start + 30 s;
//  3. a page locks only to the highest-epoch key at least threshold seats attest; a seat holding a formed key of a newer epoch stops attesting e;
//  4. locks made to the old key settle by it if it can still sign, else go back by expiry;
//  5. fewer than threshold live members: no key forms, and the table's paid rounds take no stake until its seating changes.
// WHICH EPOCH IS NEXT, AND WHEN IT STARTS, THE CLOCK ALONE SAYS (kanban #6202, ruling 22024). Before, both came from the moment each seat
// noticed: a seat that opened epoch 1 alone (its own line was bad) stayed one number ahead of the others for ever, a start some minutes apart
// was carried into every later epoch, and one member's early word did the same - five honest live seats of seven made no key. Now time is cut
// into slots of 31 minutes from one fixed moment; in slot m the only epoch that can be opened, by any committee, has number m and the slot's
// start G(m). A number or start that is not the running slot's is not read. Numbers jump; a newer formed key stands over an older one.
// Seat-to-seat plus one page rule, no protocol version. Here: the decisions, pure; server.js keyEpochWatch asks the members and acts.

export const KEY_EPOCH_SHORT_MS = 30 * 60000;      // ruling 2: 30 minutes without threshold attestations
export const KEY_EPOCH_HEADER = 'x-claim-key-epoch';            // the epoch of the key a seat's GET /claim-key attests
export const KEY_EPOCH_OPEN_HEADER = 'x-claim-key-epoch-open';  // "epoch:clock ms" - the newest epoch the seat opened or joined
const KEY_EPOCH_MOST = 0xffff;

/**
 * THE FIXED MOMENT THE SLOTS ARE COUNTED FROM: SET ON THE DAY OF THE ROLL, the same in every seat, and never changed afterwards (another
 * value gives other numbers for the same time). Before it no epoch can be opened.
 */
export const KEY_EPOCH_SLOTS_FROM_MS = Date.parse('2026-12-28T00:00:00Z');
/** The number of the first slot: above every number a seat gave before the slots (served + 1, counted from 1), so none is used twice. */
export const KEY_EPOCH_FIRST = 64;
/** A slot is the 30 minutes an epoch has for its attempts, the 30 s before its deadline D, and 30 s more in which it is written FAILED. */
export const KEY_EPOCH_SLOT_EXTRA_MS = 60000;
/**
 * THE LATEST POINT OF A SLOT AT WHICH ITS EPOCH IS STILL OPENED OR JOINED: half of the 30 minutes, later than that a seat waits for the next
 * slot, at most 16 minutes. Measured with five live members of seven, the last one 60 s after the first: opened 0, 4, 8, 12 or 15 min into the
 * slot, 20 orders each, the key formed in that slot every time, at most 3 min after the opening. That needs attempts counted from the slot's
 * D at every member (dkg.js finishAttempts); an opening just before this point whose fellows hear of it after it forms in the next slot.
 */
export const KEY_EPOCH_JOIN_PART = 0.5;

/** The length of a slot: 31 minutes, and shorter with a shorter trigger time (ARENA_KEY_EPOCH_SHORT_MS, tests and devnets). */
export const keyEpochSlotMs = (shortMs = KEY_EPOCH_SHORT_MS) => shortMs + KEY_EPOCH_SLOT_EXTRA_MS;
/** G(m): when slot m starts. */
export const keyEpochSlotStart = (keyEpoch, shortMs = KEY_EPOCH_SHORT_MS) => KEY_EPOCH_SLOTS_FROM_MS + (keyEpoch - KEY_EPOCH_FIRST) * keyEpochSlotMs(shortMs);
/** The slot running at `nowMs`: { keyEpoch, clockMs, endMs }, or null before the fixed moment and past the last number. */
export function keyEpochSlotAt(nowMs, shortMs = KEY_EPOCH_SHORT_MS) {
  if (!Number.isFinite(nowMs) || nowMs < KEY_EPOCH_SLOTS_FROM_MS) return null;
  const keyEpoch = KEY_EPOCH_FIRST + Math.floor((nowMs - KEY_EPOCH_SLOTS_FROM_MS) / keyEpochSlotMs(shortMs));
  if (keyEpoch > KEY_EPOCH_MOST) return null;
  const clockMs = keyEpochSlotStart(keyEpoch, shortMs);
  return { keyEpoch, clockMs, endMs: clockMs + keyEpochSlotMs(shortMs) };
}
/**
 * HOW MUCH OF THE NUMBERS IS USED (the health watcher alerts at three quarters): { keyEpoch, most, used 0..1, lastsUntilMs }.
 * With slots of 31 minutes from 2026-12-28 the last number, 65535, runs out on 2030-11-06; past it no epoch can be opened.
 */
export function keyEpochRange(nowMs, shortMs = KEY_EPOCH_SHORT_MS) {
  const past = Math.max(0, Math.floor((nowMs - KEY_EPOCH_SLOTS_FROM_MS) / keyEpochSlotMs(shortMs)));
  const keyEpoch = Math.min(KEY_EPOCH_MOST, KEY_EPOCH_FIRST + past);
  return { keyEpoch, most: KEY_EPOCH_MOST, used: Math.round((keyEpoch / KEY_EPOCH_MOST) * 10000) / 10000, lastsUntilMs: keyEpochSlotStart(KEY_EPOCH_MOST + 1, shortMs) };
}

/** A seat's x-claim-key-epoch-open ("epoch:clock") - { keyEpoch, clockMs } or null. */
export function parseOpenEpoch(v) {
  const m = /^(\d{1,5}):(\d{1,15})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const keyEpoch = Number(m[1]); const clockMs = Number(m[2]);
  return keyEpoch >= 1 && keyEpoch <= KEY_EPOCH_MOST && Number.isFinite(clockMs) ? { keyEpoch, clockMs } : null;
}

/** The running slot while its epoch can still be opened or joined with time to form (KEY_EPOCH_JOIN_PART), else null. */
function slotToTake(nowMs, shortMs) {
  const s = keyEpochSlotAt(nowMs, shortMs);
  return s && nowMs - s.clockMs <= shortMs * KEY_EPOCH_JOIN_PART ? s : null;
}

/**
 * WHETHER TO JOIN THE RUNNING SLOT'S EPOCH ON A MEMBER'S WORD: { keyEpoch, clockMs } or null. `opens` [{ keyEpoch, clockMs }] (nulls skipped)
 * is what the members name, `openNow` this node's newest epoch. One member's word is enough, because it can only say what the clock says
 * already: any other number, or that number with another start, is not read. While threshold members attest the key served here one word is not
 * enough (ruling 22024): `among` members have to name it (f + 1 of the committee, so an honest one is short), because members that hold a share can
 * show their attestation to one seat alone, which the others then lack for the new key (ruling 22174). Such a seat joins; it opens nothing.
 */
export function keyEpochToJoin(opens, { openNow = 0, nowMs, attested = false, among = Infinity, shortMs = KEY_EPOCH_SHORT_MS } = {}) {
  const s = slotToTake(nowMs, shortMs);
  if (!s || openNow >= s.keyEpoch) return null;
  return (opens || []).filter((o) => o && o.keyEpoch === s.keyEpoch && o.clockMs === s.clockMs).length >= (attested ? among : 1) ? { keyEpoch: s.keyEpoch, clockMs: s.clockMs } : null;
}

/**
 * ONE WATCH OF A COMMITTEE'S CURRENT KEY (ruling 2): `short` the kept { keyEpoch, since } (or null), `servedEpoch` the epoch of the key this
 * node serves, `openEpoch` its newest epoch, `attested` whether threshold seats attest the served key (or a newer one) now. Answers the new
 * `short` and `open` - { keyEpoch, clockMs } to open now, or null: the running slot's epoch once the key has been short for `shortMs`, or
 * the next slot's when this one is too far on. `short` stays until the key is attested or another is served, so a slot that made no key is
 * followed by the next one; nothing is counted from a failure. `retired` (#6273, ruling 22223): this node holds the proof that the served key's
 * dealer is crooked - no 30 minutes are waited for, the slots stay the same.
 */
export function keyEpochTrigger({ short = null, servedEpoch = 0, openEpoch = 0, attested = false, retired = false, nowMs, shortMs = KEY_EPOCH_SHORT_MS } = {}) {
  if (attested) return { short: null, open: null };
  const kept = short && short.keyEpoch === servedEpoch ? short : { keyEpoch: servedEpoch, since: nowMs };
  const s = retired || nowMs - kept.since >= shortMs ? slotToTake(nowMs, shortMs) : null;
  return { short: kept, open: s && openEpoch < s.keyEpoch ? { keyEpoch: s.keyEpoch, clockMs: s.clockMs } : null };
}
