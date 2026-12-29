// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PIECE OF WORK COSTS, IN THE THREAD'S OWN PROCESSOR TIME (kanban #7792). A clock on the wall also counts the time in which the machine ran something
// else, so a limit in its milliseconds went red on a busy runner with nothing wrong.

/** Milliseconds of processor time this thread has used so far. */
export const threadMs = () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };

/** Milliseconds this thread has worked or waited so far, without the time in which it had work and the machine did not run it. For a limit on an answer that must
 *  not WAIT for anything either: a timer or a build awaited is idle time of the event loop, a slow machine is not. */
export const workedOrWaitedMs = () => threadMs() + performance.eventLoopUtilization().idle;

/** Watches for the longest stretch of work after which the event loop came round again: `stop()` answers it in this thread's processor time. */
export function longestHold() {
  let worst = 0, last = threadMs(), next = null;
  const turn = () => { const now = threadMs(); worst = Math.max(worst, now - last); last = now; };
  const beat = () => { turn(); next = setTimeout(beat, 1); };
  beat();
  return { stop() { clearTimeout(next); turn(); return worst; } };
}
