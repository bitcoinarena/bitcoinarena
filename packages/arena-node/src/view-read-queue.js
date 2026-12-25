// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STARTING SEAT READS ITS CHAIN VIEWS A FEW AT A TIME, THE ROUNDS NEAREST NOW FIRST (kanban #5530).
//
// Measured 2026-12-18 on the seat host: a restarted seat asked for 285 chain views at once (one per census height, committee time and
// depth - its rounds of today and its closed rounds back to October), each over the whole-census window of ~10,700 blocks. All of them
// went to bitcoind together: at 14:58:56Z 280 failed at once on a timeout, each rested a minute and they came back together, and the seat
// drew today's committees 25-35 min after its start - the rounds a player can join waited behind the closes of rounds weeks old.
//
// A read asked for here waits its turn: at most `max` run at once, and the next one is the waiting read whose time (`atMs`, the round's
// committee time) is nearest to now - the rounds being drawn today come before old closes and far-future grids. A read that waits has
// not reached bitcoind, so no fetch timeout counts its wait. The answer is the read's own (a failed read throws to its caller as before).

export const VIEW_READS_AT_ONCE = 4;

/** ARENA_VIEW_READS_AT_ONCE, or VIEW_READS_AT_ONCE when it is unset or not a positive whole number. */
export function viewReadsAtOnce(env = process.env) {
  const n = Number(env.ARENA_VIEW_READS_AT_ONCE);
  return Number.isInteger(n) && n > 0 ? n : VIEW_READS_AT_ONCE;
}

export function viewReadQueue({ max = VIEW_READS_AT_ONCE, now = Date.now } = {}) {
  if (!(Number.isInteger(max) && max > 0)) throw new Error(`reads at once is a positive whole number, not ${max}`);
  let running = 0;
  const waiting = [];                         // { read, atMs, ok, no }
  const distance = (w, t) => (Number.isFinite(w.atMs) ? Math.abs(w.atMs - t) : Infinity);
  const next = () => {
    while (running < max && waiting.length) {
      const t = now();
      let best = 0;
      for (let i = 1; i < waiting.length; i++) if (distance(waiting[i], t) < distance(waiting[best], t)) best = i;
      const [w] = waiting.splice(best, 1);
      running++;
      let p;
      try { p = Promise.resolve(w.read()); } catch (e) { p = Promise.reject(e); }
      p.then(w.ok, w.no).finally(() => { running--; next(); });
    }
  };
  return {
    /** Runs `read()` when its turn comes; `atMs` the time its round is drawn at (nearest to now goes first; none: last). */
    run(read, atMs) {
      return new Promise((ok, no) => { waiting.push({ read, atMs: Number(atMs), ok, no }); next(); });
    },
    get running() { return running; },
    get waiting() { return waiting.length; },
  };
}
