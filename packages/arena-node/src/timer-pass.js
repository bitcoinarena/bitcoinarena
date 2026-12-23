// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TIMER'S PASS THAT THROWS ENDS NEITHER THE PROCESS NOR THE TIMER (kanban #6881). A seat's store has no busy timeout: one read of a locked
// store inside a setInterval, or in an async callback nobody waits for, ended the whole seat.

/** The same fault reads the same whatever round, time or count its message names. */
export const faultOf = (e) => String(e?.message ?? e).replace(/\b[0-9a-f]*\d[0-9a-f]*\b/gi, '#').slice(0, 200);

const HOUR_MS = 3600000, SAID_MAX = 1024;

/**
 * `pass(place, run, { threw })` -> the function a timer calls: it runs `run` with the arguments given and answers what `run` answers. A throw or
 * a rejection is logged, then `threw()` puts back what the pass had taken off its list. `failed(place, e)` only logs: one line per place and
 * fault an hour. Once `stopped()` nothing runs and nothing is logged.
 */
export function timerPasses({ stopped, say = (line) => console.error(line), now = Date.now }) {
  const saidAt = new Map();   // place and fault -> when it was last logged
  const failed = (place, e) => {
    const key = `${place}: ${faultOf(e)}`, at = now();
    if (stopped() || at - (saidAt.get(key) ?? -Infinity) < HOUR_MS) return;
    saidAt.delete(key);
    saidAt.set(key, at);
    if (saidAt.size > SAID_MAX) saidAt.delete(saidAt.keys().next().value);
    say(`[timer] ${place}: ${e?.message ?? e} - goes on with its next pass`);
  };
  const pass = (place, run, { threw } = {}) => {
    const caught = (e) => { failed(place, e); if (!stopped()) threw?.(); };
    return (...args) => {
      if (stopped()) return undefined;
      try {
        const got = run(...args);
        return typeof got?.then === 'function' ? got.then(undefined, caught) : got;
      } catch (e) { return caught(e); }
    };
  };
  return { pass, failed };
}
