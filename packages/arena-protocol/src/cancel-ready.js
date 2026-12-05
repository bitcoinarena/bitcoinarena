// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PROVISIONAL MARKET CANCELS IN TWO STEPS (RULED #4422 comment 13015 and #4425 comment 13038, kanban #4181; rounds of version 40).
//
// Inside the last CANCEL_PLAYER_DOOR_MARGIN_MS before a market's entry close a handed-on cancel is taken only on other seats' listings, and a
// listing cannot prove when its seat took the cancel: one colluding seat listing it to some askers only split the tables (audit
// q90-collusion-gossip-1, through the #3295 grace). From version 40:
//   HELD: a cancel a seat took at its own player door before the margin, or in the margin on f + 1 seats' held listings - stands as before.
//   PROVISIONAL: a cancel taken in the margin on fewer (the #3295 grace's one listing, or f + 1 listings not all held) - handed on, listed
//                as provisional, and out of nothing yet.
//   LIST: from the close each seat serves its cancel list signed by its node key (cancelListId), each cancel held or provisional.
//   READY: a seat marks a cancel READY - signed by its node key over cancelReadyId(round, entry) - when 2f + 1 seats' signed lists name it
//          (held or provisional; its own counts) or f + 1 seats' READY marks over it verify. A READY mark stays.
//   STANDS: a provisional cancel stands at a seat only with 2f + 1 seats' READY marks by the decision instant - for an attested market the
//           end of its objection window (the common cut of #4404) plus MARKET_CUT_GRACE_MS; no seat builds its table before it.
import { taggedHash } from './hash.js';
import { TAG } from './constants.js';

const b = (x) => (x instanceof Uint8Array ? x : new Uint8Array(x));

/** What a seat signs (BIP-340, its node key) to mark the cancel of `entryId` in `roundId` READY. */
export const cancelReadyId = (roundId, entryId) => {
  const m = new Uint8Array(64); m.set(b(roundId), 0); m.set(b(entryId), 32);
  return taggedHash(TAG.cancelReady, m);
};

/**
 * What a seat signs over its cancel list of a round: the round, then each cancel in entry order - its entry id, its player's signature and one
 * byte, 1 for provisional. `items`: [{ entryId, signature, provisional }].
 */
export const cancelListId = (roundId, items) => {
  const sorted = [...items].map((i) => ({ e: b(i.entryId), s: b(i.signature), p: i.provisional ? 1 : 0 }))
    .sort((x, y) => Buffer.compare(Buffer.from(x.e), Buffer.from(y.e)));
  const m = new Uint8Array(32 + sorted.length * 97);
  m.set(b(roundId), 0);
  sorted.forEach((i, k) => { const o = 32 + k * 97; m.set(i.e, o); m.set(i.s, o + 32); m[o + 96] = i.p; });
  return taggedHash(TAG.cancelList, m);
};

/** f of n seats: floor((n - 1) / 3). */
export const cancelFaultsOf = (n) => Math.max(0, Math.floor((Number(n) - 1) / 3));

/** The rule over counts: n seats, `lists` seats whose signed list names it, `readySeats` distinct seats whose READY mark verifies -> { ready, stands }. */
export function cancelReadyRule({ n, lists, readySeats }) {
  const f = cancelFaultsOf(n);
  return { ready: lists >= 2 * f + 1 || readySeats >= f + 1, stands: readySeats >= 2 * f + 1 };
}
