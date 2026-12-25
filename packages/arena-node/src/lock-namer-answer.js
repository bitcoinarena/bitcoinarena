// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /lock-namer'S ANSWER AND THE MOST A SEAT READS OF IT (kanban #5848, ruling 16890): the entry this seat took first naming a lock outpoint and
// at most LOCK_NAMER_CLAIMS claimed entries, each entry in hex. The asking seat read 64 KiB, so one 4,096-outpoint entry (328,624 bytes as an
// answer) lost that peer's word on who named the lock first. The door writes with lockNamerAnswer and the bound is that same writer at its widest.
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { LOCK_CLAIM_BYTES } from '../../arena-protocol/src/lock-claim.js';

export const LOCK_NAMER_CLAIMS = 8;

/** The answer: `first` { entryId, joinedMs, bytes }, `claims` [{ entryId, bytes, sig }] in the order this seat took them, `staked` a boolean. */
export const lockNamerAnswer = (first, claims, staked) => ({
  entry: toHex(first.entryId), joinedMs: first.joinedMs, bytes: toHex(first.bytes),
  claimed: claims.slice(0, LOCK_NAMER_CLAIMS).map((c) => ({ entry: toHex(c.entryId), bytes: toHex(c.bytes), sig: toHex(c.sig) })), staked,
});

const BARE = { entryId: new Uint8Array(32), joinedMs: -Number.MAX_SAFE_INTEGER, bytes: new Uint8Array(0), sig: new Uint8Array(LOCK_CLAIM_BYTES) };
/** The widest answer: every claim slot filled, each entry entryMaxBytes() wide, the longest time and `staked` JSON writes. */
export const lockNamerMaxBytes = () => JSON.stringify(lockNamerAnswer(BARE, Array(LOCK_NAMER_CLAIMS).fill(BARE), false)).length
  + (1 + LOCK_NAMER_CLAIMS) * 2 * entryMaxBytes();

const hexOf = (s, bytes) => typeof s === 'string' && s.length === 2 * bytes;
/** Whether an answer's entry, or one of its claims, has an id of 32 bytes in hex and entry bytes no wider than an entry can be. */
export const lockNamedFits = (x) => !!x && hexOf(x.entry, 32) && typeof x.bytes === 'string' && x.bytes.length <= 2 * entryMaxBytes();
export const lockClaimFits = (c) => lockNamedFits(c) && hexOf(c.sig, LOCK_CLAIM_BYTES);
