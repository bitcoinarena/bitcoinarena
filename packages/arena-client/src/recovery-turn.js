// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN THE NEXT WALLET RESTORE OF A TAB MAY START (kanban #6018, #7016). One at a time: the next starts when none that runs has read on for its own
// standstill limit. The federation the player is in waits less: it starts beside ONE read that is silent for it, never beside two. Silent for it: before
// its first slice, only when its guardians did not answer while those of the player's own did (federation-answers.js): on a slow line that slice takes minutes. Then, and after a
// slice: nothing for FIRST_BESIDE_MS, or for twice its longest gap so far if that is longer. Never longer than the read's own limit.
// A read that moves keeps its turn also against it (two side by side share the line). Each read has a store of its own, so none is touched by the other.
export const FIRST_BESIDE_MS = 60000;
export const ASK_AFTER_MS = FIRST_BESIDE_MS - 20000;   // so long without a slice and the guardians are asked: their answer is there before the time above

/**
 * How long until one of those that wait may start, in ms; 0 or less: now.
 * `running`: the progress of each read under way ({ federation, stillMs, gapMs: its longest gap between two slices, unset before the first, answers: false only when its guardians were asked and
 * did not answer }); `silentSince(r)`: since when it has not read on.
 * `first`: the progress of the one that waits and is the player's federation, or null. Never beside another read of that same federation.
 */
export function turnLeftMs(running, first, silentSince, now) {
  const beside = first && [...running].length < 2 && ![...running].some((r) => r.federation === first.federation);
  const sooner = (r) => beside && (r.gapMs !== undefined || r.answers === false);
  let left = 0;
  for (const r of running) left = Math.max(left, silentSince(r) + (sooner(r) ? Math.min(Math.max(FIRST_BESIDE_MS, 2 * (r.gapMs || 0)), r.stillMs) : r.stillMs) - now);
  return left;
}
