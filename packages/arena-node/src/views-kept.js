// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// THE CHAIN VIEWS A SEAT KEEPS, BOUNDED (kanban #5215). main.js keeps one chain view per key `censusHeight:committeeTime:confirmations`,
// and every series round names its own committee time (start - lead), so every round a seat asks about - listings 72 h ahead, the
// presence window, the stall tick over 7 days, closes, verifies - added one view that stayed for the life of the process. Each view
// holds its block and hash lists (one entry per block since the census' first block, ~10,700 on testnet4 in 2026-12) and anchors the
// per-view indexes kept beside it (roster.js whereOf, census.js WARM_WRAPPED): measured on testnet4 seats 2026-12-16, 2.3-2.7 GB RSS
// within hours of a restart and one seat out of heap at its 2 GB limit.
//
// A view not asked for in `idleMs` is let go at the next sweep, and past `max` the least recently asked one goes first. The blocks
// themselves stay in the shared block cache (chain-rpc.js blockCache), so a view asked for again is read again from memory, not from
// bitcoind. Same answers as before: a view let go is read again exactly as a view never read (chainFor answers undefined meanwhile,
// as it always has while a read is in flight).
export const VIEWS_KEPT_MAX = 512;
export const VIEW_IDLE_MS = 15 * 60_000;

export function keptViews({ max = VIEWS_KEPT_MAX, idleMs = VIEW_IDLE_MS, now = () => Date.now() } = {}) {
  if (!(Number.isInteger(max) && max > 0)) throw new Error('keptViews: max is a positive integer');
  const kept = new Map();                     // key -> { value, at } in order of the last ask, oldest first
  const touch = (key, e) => { e.at = now(); kept.delete(key); kept.set(key, e); };
  const trim = () => { while (kept.size > max) kept.delete(kept.keys().next().value); };
  return {
    has: (key) => kept.has(key),
    get: (key) => { const e = kept.get(key); if (!e) return undefined; touch(key, e); return e.value; },
    set(key, value) { touch(key, { value, at: 0 }); trim(); return this; },
    delete: (key) => kept.delete(key),
    clear: () => kept.clear(),
    /** Lets go every view not asked for in idleMs; returns how many went. */
    sweep() {
      const cut = now() - idleMs;
      let n = 0;
      for (const [key, e] of kept) { if (e.at >= cut) break; kept.delete(key); n++; }
      return n;
    },
    get size() { return kept.size; },
    *values() { for (const e of kept.values()) yield e.value; },
    keys: () => kept.keys(),
  };
}
