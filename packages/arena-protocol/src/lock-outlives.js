// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LENGTH OF A GAME ROUND'S LOCKS (kanban #7411). Not in lock-expiry.js: the pages' bundles hold that file, and only the seats ask this.
import { LOCK_EXPIRY_MARGIN_MS } from './lock-expiry.js';
import { windowsOf } from './window.js';

/** The time one block of a game lock is reckoned at (kanban #7411). */
export const GAME_LOCK_BLOCK_MS = 600000n;
/**
 * The blocks a game round's lock needs (kanban #7411): from nowMs to the end of the round's last window (window.js ownFinalAfterMs) and LOCK_EXPIRY_MARGIN_MS.
 * A market round names its own span (stakeExpiryFits).
 */
export function lockOutlivesRound(contract, { blocksLeft, nowMs }) {
  const spanMs = windowsOf(contract).ownFinalAfterMs + LOCK_EXPIRY_MARGIN_MS - BigInt(Math.floor(Number(nowMs)));
  const need = spanMs <= 0n ? 0 : Number((spanMs + GAME_LOCK_BLOCK_MS - 1n) / GAME_LOCK_BLOCK_MS);
  if (Number.isInteger(blocksLeft) && blocksLeft > 0 && blocksLeft >= need) return { ok: true, need };
  return { ok: false, need, why: `has ${blocksLeft} blocks left, and the round is settled up to ${need} blocks from now: it would go back to its player first` };
}
