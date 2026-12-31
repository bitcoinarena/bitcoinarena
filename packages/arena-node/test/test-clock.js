// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FIXTURES' SHARED CLOCK THAT SKIPS (§13A, WINDOW-10-SPEC, RULED 2026-10-01): the objection window is exactly
// 600 s of wall time from the round's end, and no test waits ten real minutes. Every fixture daemon reads this clock as
// its round store's (`roundClock`): the wall clock plus an offset; the clock itself never goes back. `skipTo(ms)` moves every daemon in the
// process to that instant at once - one network, one time - and nothing in between happens: the windows close as they
// would ten minutes later. One clock per process; node --test runs each file in its own.
let offset = 0, held = null;

/** Now, on the fixtures' clock (ms). */
export const testNow = () => held ?? Date.now() + offset;

/** From here on the clock stands still and only skipTo and skipBy move it: what a test sets up before an instant is there before it, however slow the machine (kanban #7750). */
export function holdClock() { held = testNow(); }

/** The clock runs on from the instant it stood at. */
export function releaseClock() { if (held !== null) { offset = held - Date.now(); held = null; } }

/**
 * While `work` runs the clock goes by the turns of this process: a step for each turn that ran, so a machine that stands still for seconds costs one step and
 * no window of the work is over before the work had its turns (kanban #8400). A clock that is held already is left to its holder.
 */
export async function clockByTurns(work, stepMs = 50) {
  if (held !== null) return work();
  holdClock();
  const turns = setInterval(() => skipBy(stepMs), stepMs);
  try { return await work(); } finally { clearInterval(turns); releaseClock(); }
}

/** Move the clock forward to `ms` (never back). Returns the offset now in force. */
export function skipTo(ms) {
  const d = Number(ms) - testNow();
  if (d > 0) { if (held === null) offset += d; else held += d; }
  return offset;
}

/** Move the clock forward by `ms`. */
export function skipBy(ms) {
  return skipTo(testNow() + Number(ms));
}

/** The instant a seat decides a round's §13C result window and may sign FINAL: its end + 600 s + 5 s (WINDOW-10-SPEC). */
export async function decidesFromMs(contract) {
  const { windowsOf } = await import('../../arena-protocol/src/window.js');
  return Number(windowsOf(contract).finalAfterMs);
}

/** closeRound for a round of plain picks (kanban #7585). Its entries send no run, so closeRound's wait for every run to be
 *  published never ends early and sits out its whole 30 s. What such a close does is each seat's pull of the picks
 *  (server.js pullPickLocks): that is waited for, just after the round's end, and the clock then goes past final_after. */
export async function closePickRound(w) {
  const { closeRound } = await import('./lock-round-fixture.js');
  const { windowsOf } = await import('../../arena-protocol/src/window.js');
  const seats = w.nodes || [w.a, w.b];
  const runs = () => seats.map((d) => d.pickPulls(w.rid).runs);
  const before = runs();
  await closeRound(w, { window: false });
  const { openMs, finalAfterMs } = windowsOf(w.c);
  skipTo(Number(openMs) + 1000);
  for (let turns = 0; runs().some((n, i) => n <= before[i]); turns++) {
    if (turns >= 600) throw new Error(`a seat's pull of the picks did not run at the close: ${JSON.stringify({ before, now: runs() })}`);
    await new Promise((go) => setTimeout(go, 50));
  }
  skipTo(Number(finalAfterMs) + 50);
}
