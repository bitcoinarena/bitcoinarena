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
export function reserveRefusalGate({ keyFor, censusNamesAny, keptKey = () => null, now = () => performance.now() /* a clock nobody sets back (kanban #6943) */, askMs = 60000, unknownAskMs = 10000, onChange = () => {} }) {
  const missing = new Set(), unknown = new Set(), asked = new Map();   // federation hex; federation hex; federation hex -> ms asked
  const settle = (fed, k) => {
    if (k) { if (missing.has(fed)) onChange(fed, false); missing.delete(fed); unknown.delete(fed); return; }
    let named = true;
    try { named = !!censusNamesAny(); } catch { named = false; }
    if (!named) { unknown.add(fed); return; }   // the previous state stands
    unknown.delete(fed); if (!missing.has(fed)) { missing.add(fed); onChange(fed, true); }
  };
  const lacks = (fed) => {
    if (!missing.has(fed)) return false;
    if (unknown.has(fed)) { let k = null; try { k = keptKey(fed); } catch { k = null; } if (k) return false; }
    return true;
  };
  return {
    refusal(fed) {
      const t = now();
      if (!asked.has(fed) || t - asked.get(fed) > (unknown.has(fed) ? unknownAskMs : askMs)) {
        asked.set(fed, t);
        if (asked.size > 1024) asked.delete(asked.keys().next().value);
        Promise.resolve().then(() => keyFor(fed)).then((k) => settle(fed, k), () => {});
      }
      return lacks(fed);
    },
    /** The same answer, asking nothing (another seat's question must not start a search here). */
    lacks,
    /** The federations found without a key (hex). */
    missing: () => [...missing].filter(lacks),
    /** For tests and /reserves: the gate's view of a federation. */
    stateOf(fed) { return { missing: missing.has(fed), unknown: unknown.has(fed), askedAt: asked.get(fed) || null }; },
  };
}

/**
 * HOW MANY OF A ROUND'S SEATS KNOW NO RESERVE KEY (kanban #6943). A game's round settles with a threshold of its seats' signatures, and a seat without the
 * federation's reserve key signs none until it has one. So one seat's own lack stops nothing: the round is refused before its stake only by a seat that lacks the
 * key itself and knows that so many of the round's other seats lack it too that the threshold cannot come together. A seat that has its key asks nobody. A seat
 * that did not answer, or runs a build without this question, counts as having one: the player is taken, as before.
 * `askSeat(base, fed)` answers whether that seat says it lacks the key; an answer stands `keepMs`. `peerLacks` never waits: `askAll` runs ahead, by the seat's own timer.
 */
export function reserveShortage({ askSeat, now = () => performance.now(), keepMs = 90000, againMs = 10000 }) {
  const said = new Map();   // `${federation hex} ${base}` -> { at, lacks }
  const norm = (u) => String(u).replace(/(?<!\/)\/+$/, '');
  const askAll = (fed, bases) => Promise.all([...new Set(bases.map(norm))].map(async (base) => {
    const k = `${fed} ${base}`, was = said.get(k);
    if (was && now() - was.askedAt < againMs) return;
    const row = { ...(was || { lacks: false, at: 0 }), askedAt: now() };
    said.delete(k); said.set(k, row);
    if (said.size > 4096) said.delete(said.keys().next().value);
    let lacks = false; try { lacks = (await askSeat(base, fed)) === true; } catch { lacks = false; }
    row.lacks = lacks; row.at = now();
  }));
  return {
    askAll,
    /** How many of these seats said, not longer than `keepMs` ago, that they lack the key. */
    lacking: (fed, bases) => [...new Set(bases.map(norm))].filter((b) => { const r = said.get(`${fed} ${b}`); return !!r && r.lacks && now() - r.at < keepMs; }).length,
  };
}
