// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PLAYER READS OF A STAKE THAT COMES BACK BY ITSELF, and of the rounds of his other browsers (kanban #6892): one place for the lobby and the wallet's own page.
import { blocksAsTime } from './page-lock.js';

/** When a lock comes back by itself: `back` { block, now, blockSecs }. */
export function backWhen(back) {
  const n = (x) => Number(x).toLocaleString('en-US'), left = back.block - back.now;
  return left > 0 ? `in about ${blocksAsTime(left, back.blockSecs)} (at block ${n(back.block)}, now ${n(back.now)})` : 'in a few minutes';
}
/** How far back the rounds of another browser are found. */
export const EARLIER_HELP = 'On a new device your wallet finds the winnings and stakes of your latest rounds by itself, up to about 6 days back. Older ones are only collected in the browser you played them in: open it once.';
/** A round found: { state: 'coming' | 'waiting', msat, back }. */
export function earlierLine(f) {
  const sat = (BigInt(f.msat) / 1000n).toLocaleString('en-US');
  return f.state === 'coming' ? `We found ${sat} sat of an earlier round, they are on their way into your wallet.` : `We found your stake of ${sat} sat of an earlier round. It comes back by itself ${backWhen(f.back)}.`;
}
