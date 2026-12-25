// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET WHOSE FEDERATION HAS NO RESERVE KEY TAKES NO ORDER (kanban #803): the seat refuses handout, entry and lock of a market that pays the
// protocol reserve while it has found no reserve key for the market's federation, asks again in the background each minute, and opens again
// by itself once a key stands. A federation not asked yet is not refused.
// AN EMPTY CENSUS READ IS UNKNOWN, NOT MISSING (kanban #5524, measured 2026-12-18: seat 1 refused 36 and seat 2 20 Up/Down handouts in an hour,
// "no reserve key - the census this seat reads names no guardian seats for it (federations named: none)"): when the census read names no
// federation at all, a null key says nothing about this federation. It keeps the state it had, is not refused while a key for it is kept, and is
// asked again sooner. A federation the census does name, with no key found, is refused as before.

/**
 * The reserve pause of a seat. `keyFor(fed)` (async) answers the federation's reserve key or null; `censusNamesAny()` says whether the census
 * this seat reads names any federation at all; `keptKey(fed)` answers a reserve key kept for it (any epoch) or null.
 * `refusal(fed)` is true while the market must pause; it starts a background ask when one is due.
 */
export function reserveRefusalGate({ keyFor, censusNamesAny, keptKey = () => null, now = () => Date.now(), askMs = 60000, unknownAskMs = 10000 }) {
  const missing = new Set(), unknown = new Set(), asked = new Map();   // federation hex; federation hex; federation hex -> ms asked
  const settle = (fed, k) => {
    if (k) { missing.delete(fed); unknown.delete(fed); return; }
    let named = true;
    try { named = !!censusNamesAny(); } catch { named = false; }
    if (!named) { unknown.add(fed); return; }   // the previous state stands
    unknown.delete(fed); missing.add(fed);
  };
  return {
    refusal(fed) {
      const t = now();
      if (t - (asked.get(fed) || 0) > (unknown.has(fed) ? unknownAskMs : askMs)) {
        asked.set(fed, t);
        if (asked.size > 1024) asked.delete(asked.keys().next().value);
        Promise.resolve().then(() => keyFor(fed)).then((k) => settle(fed, k), () => {});
      }
      if (!missing.has(fed)) return false;
      if (unknown.has(fed)) { let k = null; try { k = keptKey(fed); } catch { k = null; } if (k) return false; }
      return true;
    },
    /** For tests and /reserves: the gate's view of a federation. */
    stateOf(fed) { return { missing: missing.has(fed), unknown: unknown.has(fed), askedAt: asked.get(fed) || null }; },
  };
}
