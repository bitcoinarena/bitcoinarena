// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A SEAT OPENS OR JOINS A COMMITTEE'S NEXT CLAIM-KEY EPOCH (kanban #4450, spec ruling #4450 comment 13470).
//
// Live (#4449, 2026-12-05 from 15:38Z): the paid RPS table's claim key had been made with five holders at threshold five, and one of them
// (an outside node) answered 500 for good - every paid entry failed "claim key confirmed by only 4 of 5", and without that share the key
// could sign nothing. The ruling:
//  1. a claim key carries an epoch per scope (the committee); the first key is epoch 0;
//  2. a seated member that for 30 minutes cannot gather threshold attestations of the scope's current key (from its holders, by GET
//     /claim-key) opens the next epoch: a new claim-key DKG by the attempt rules among the scope's seated members, D = the moment the first
//     member opened it + 30 s; any member may open it, and members join an open epoch as soon as they hear of it;
//  3. a page locks only to the highest-epoch key at least threshold seats attest; a seat holding a formed key of epoch e+1 stops attesting e;
//  4. locks made to the old key settle by it if it can still sign, else go back by expiry;
//  5. fewer than threshold live members: no key forms, and the table's paid rounds take no stake until its seating changes.
// Seat-to-seat plus one page rule, no protocol version. Here: the two decisions, pure; server.js keyEpochWatch asks the members and acts.

export const KEY_EPOCH_SHORT_MS = 30 * 60000;      // ruling 2: 30 minutes without threshold attestations
export const KEY_EPOCH_CLOCK_GRID_MS = 60000;      // an opened epoch's clock: the next whole minute (two members opening apart agree more often)
export const KEY_EPOCH_HEADER = 'x-claim-key-epoch';            // the epoch of the key a seat's GET /claim-key attests
export const KEY_EPOCH_OPEN_HEADER = 'x-claim-key-epoch-open';  // "epoch:clock ms" - the newest epoch the seat opened or joined
const KEY_EPOCH_MOST = 0xffff;

/** A seat's x-claim-key-epoch-open ("epoch:clock") - { keyEpoch, clockMs } or null. */
export function parseOpenEpoch(v) {
  const m = /^(\d{1,5}):(\d{1,15})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const keyEpoch = Number(m[1]); const clockMs = Number(m[2]);
  return keyEpoch >= 1 && keyEpoch <= KEY_EPOCH_MOST && Number.isFinite(clockMs) ? { keyEpoch, clockMs } : null;
}

/**
 * WHICH OPEN EPOCH TO JOIN (ruling 2, "members join an open epoch as soon as they hear of it"): the newest the members name, at the
 * earliest clock named for it - if it is newer than this node's own open epoch, or the same with an earlier clock. null: nothing to do.
 * `opens` [{ keyEpoch, clockMs }] (nulls skipped); `openNow` this node's newest open epoch; `clockOf(e)` its clock of epoch e, or null.
 */
export function keyEpochToJoin(opens, { openNow = 0, clockOf = () => null } = {}) {
  let join = null;
  for (const o of opens || []) {
    if (!o || !(o.keyEpoch >= 1)) continue;
    if (!join || o.keyEpoch > join.keyEpoch || (o.keyEpoch === join.keyEpoch && o.clockMs < join.clockMs)) join = o;
  }
  if (!join || join.keyEpoch < openNow) return null;
  const had = clockOf(join.keyEpoch);
  return had === null || had === undefined || join.clockMs < had ? join : null;
}

/**
 * ONE WATCH OF A COMMITTEE'S CURRENT KEY (ruling 2): `short` the kept { keyEpoch, since } (or null), `servedEpoch` the epoch of the key this
 * node serves, `openEpoch` its newest open epoch, `attested` whether threshold seats attest the served key now. Answers the new `short`
 * and `open` - { keyEpoch, clockMs } to open now, or null. The next epoch opens only when no newer one is already open here (an epoch
 * still forming is given its own time; with fewer than threshold live members none forms - ruling 5).
 */
export function keyEpochTrigger({ short = null, servedEpoch = 0, openEpoch = 0, attested = false, nowMs, shortMs = KEY_EPOCH_SHORT_MS,
  gridMs = KEY_EPOCH_CLOCK_GRID_MS } = {}) {
  if (attested) return { short: null, open: null };
  const s = short && short.keyEpoch === servedEpoch ? short : { keyEpoch: servedEpoch, since: nowMs };
  if (nowMs - s.since >= shortMs && openEpoch === servedEpoch && servedEpoch < KEY_EPOCH_MOST)
    return { short: null, open: { keyEpoch: servedEpoch + 1, clockMs: Math.ceil(nowMs / gridMs) * gridMs } };
  return { short: s, open: null };
}
