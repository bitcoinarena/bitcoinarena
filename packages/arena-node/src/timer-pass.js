// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TIMER'S PASS THAT THROWS ENDS NEITHER THE PROCESS NOR THE TIMER (kanban #6881). A seat's store has no busy timeout: one read of a locked
// store inside a setInterval, or in an async callback nobody waits for, ended the whole seat.

/** The same fault reads the same whatever round, time or count its message names. */
export const faultOf = (e) => String(e?.message ?? e).replace(/\b[0-9a-f]*\d[0-9a-f]*\b/gi, '#').slice(0, 200);

const HOUR_MS = 3600000, SAID_MAX = 1024;
/** `file.js:line` of the first line of its stack that is this project's own: ` (round.js:2804)`, or nothing. */
const thrownAt = (e) => {
  const own = String(e?.stack).split('\n').find((l) => /^\s+at .*[/\\].*\.m?js:\d+:\d+\)?$/.test(l) && !/node_modules|node:/.test(l));
  return own ? ` (${/([^/\\]+:\d+):\d+\)?$/.exec(own)[1]})` : '';
};

/**
 * `pass(place, run, { threw, of })` -> the function a timer calls: it runs `run` with the arguments given and answers what `run` answers. A throw or
 * a rejection is logged, then `threw()` puts back what the pass had taken off its list; `of(...args)` is the round (hex) the pass is for.
 * `failed(place, e, of)` only logs: one line per place and fault an hour, whatever the round. Once `stopped()` nothing runs and nothing is logged.
 */
export function timerPasses({ stopped, say = (line) => console.error(line), now = Date.now }) {
  const saidAt = new Map();   // place and fault -> when it was last logged
  const failed = (place, e, of = '') => {
    const key = `${place}: ${faultOf(e)}`, at = now();
    if (stopped() || at - (saidAt.get(key) ?? -Infinity) < HOUR_MS) return;
    saidAt.delete(key);
    saidAt.set(key, at);
    if (saidAt.size > SAID_MAX) saidAt.delete(saidAt.keys().next().value);
    say(`[timer] ${place}${of && ` ${of.slice(0, 16)}`}: ${e?.message ?? e}${thrownAt(e)} - goes on with its next pass`);
  };
  const pass = (place, run, { threw, of } = {}) => {
    const caught = (e, args) => { failed(place, e, of?.(...args)); if (!stopped()) threw?.(); };
    return (...args) => {
      if (stopped()) return undefined;
      try {
        const got = run(...args);
        return typeof got?.then === 'function' ? got.then(undefined, (e) => caught(e, args)) : got;
      } catch (e) { return caught(e, args); }
    };
  };
  return { pass, failed };
}
