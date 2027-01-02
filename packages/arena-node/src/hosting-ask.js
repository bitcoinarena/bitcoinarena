// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ASKING FOR MANY HOSTING ROOTS (kanban #8453): a census with more than HOSTING_ROOTS_ASKED_AT_ONCE (roster.js) candidate roots has its asks paced
// here. Which root counts, and when one is refused, is the book's (hosting-book.js); this file only says which root is asked next and which seats.

/** At most this many asks of the queue run at the same time. */
export const ASKS_AT_ONCE = 64;
/** Roots not judged yet: this many asks a second. */
export const ASKS_PER_S = 4;
/** Roots refused as missing, asked again in rotation: this many asks per ASK_ROUND_MS. */
export const MISSING_ASKS_PER_ROUND = 64;
export const ASK_ROUND_MS = 30000;
/** A root no census named for this long is not asked for any more. */
export const WANTED_MS = 600000;
/** A seat that timed out, or took SEAT_SLOW_MS for an answer that did not serve the root, is passed over for this long; then one ask tries it. */
export const SEAT_REST_MS = 60000;
export const SEAT_SLOW_MS = 2000;

/** Up to `most` at once, filled again at `most` per `perMs`. */
function allowance(most, perMs, nowMs) {
  let left = most, at = nowMs();
  return {
    left() { const t = nowMs(); if (t > at) left = Math.min(most, left + (t - at) * most / perMs); at = t; return Math.floor(left); },
    take() { left -= 1; },
  };
}

/**
 * The queue: `ask(root)` -> promise starts one ask; `stateOf(root)` -> { judged, missing, asks, atMs, running } is the book's state of it (atMs: the
 * last ask's end, null: none). want(root) notes a root a census needs. Not judged ones go first, those asked least first, then the longest ago.
 */
export function createAskQueue({ ask, stateOf, againMs, nowMs = () => Date.now(), most = 16384 }) {
  const wanted = new Map();   // root -> when a census last named it
  const fresh = allowance(ASKS_PER_S * ASK_ROUND_MS / 1000, ASK_ROUND_MS, nowMs), again = allowance(MISSING_ASKS_PER_ROUND, ASK_ROUND_MS, nowMs);
  let running = 0, soon = false, timer = null, line = { fresh: [], again: [], atMs: -Infinity };
  const due = (s, now) => !s.running && (s.atMs === null || now - s.atMs >= againMs);

  function lineUp(now) {
    line = { fresh: [], again: [], atMs: now };
    for (const [root, seenMs] of wanted) {
      const s = stateOf(root);
      if (now - seenMs > WANTED_MS || (s.judged && !s.missing)) { wanted.delete(root); continue; }
      if (due(s, now)) (s.missing ? line.again : line.fresh).push({ root, asks: s.asks, atMs: s.atMs ?? -Infinity });
    }
    const older = (a, b) => (a.atMs === b.atMs ? 0 : a.atMs - b.atMs);
    // reversed: the next one is taken off the end
    line.fresh.sort((a, b) => a.asks - b.asks || older(a, b)).reverse();
    line.again.sort(older).reverse();
  }
  function start(list, room, missing, now) {
    while (list.length && running < ASKS_AT_ONCE && room.left() >= 1) {
      const { root } = list.pop(), s = stateOf(root);
      if (!due(s, now) || !!s.missing !== missing || (s.judged && !missing)) continue;
      room.take(); running++;
      Promise.resolve().then(() => ask(root)).catch(() => {}).finally(() => { running--; pump(); });
    }
  }
  function pump() {
    if (!wanted.size) return;
    const now = nowMs();
    // one look over all wanted roots a second at most, and a new one when a list ran out or is a round old
    const age = now - line.atMs;
    if (age >= ASK_ROUND_MS || (age >= 1000 && ((!line.fresh.length && fresh.left() >= 1) || (!line.again.length && again.left() >= 1)))) lineUp(now);
    start(line.fresh, fresh, false, now);
    start(line.again, again, true, now);
    if (!timer) { timer = setTimeout(() => { timer = null; pump(); }, 1000); if (timer.unref) timer.unref(); }
  }
  return {
    want(root) {
      if (!wanted.has(root) && wanted.size >= most) return;
      wanted.set(root, nowMs());
      // after the walk that names them: all its roots are noted before the first is asked
      if (!soon) { soon = true; queueMicrotask(() => { soon = false; pump(); }); }
    },
  };
}

/**
 * The book's fetchBundle: each of `seats()` is asked in turn, `askSeat(seat, root)` -> the bundle it serves or null, until `accept` takes one.
 * With `many` (the queue's asks) the seats are read once per ASK_ROUND_MS, and a seat that just timed out or was slow for nothing rests.
 * `all`: the ask that may refuse the root - the seats passed over are asked too, together, before it says that none serves it.
 */
export function createBundleFetch({ seats, askSeat, nowMs = () => Date.now() }) {
  const resting = new Map();   // seat -> until when
  let known = { atMs: -Infinity, list: [] };
  return async function fetchBundle(root, accept = null, { many = false, all = false } = {}) {
    const passed = [];
    if (many && nowMs() - known.atMs >= ASK_ROUND_MS) { known = { atMs: nowMs(), list: seats() }; for (const u of [...resting.keys()]) if (!known.list.includes(u)) resting.delete(u); }
    for (const u of many ? known.list : seats()) {
      if (many && resting.has(u)) {
        if (nowMs() < resting.get(u)) { passed.push(u); continue; }
        resting.set(u, nowMs() + SEAT_REST_MS);   // this ask tries it, the others still pass it over
      }
      const t0 = nowMs();
      let slow = false;
      try {
        const b = await askSeat(u, root);
        slow = nowMs() - t0 >= SEAT_SLOW_MS;
        if (b && b.root === root && (!accept || await accept(b))) { resting.delete(u); return b; }
      } catch (e) { slow = (e && e.name === 'TimeoutError') || nowMs() - t0 >= SEAT_SLOW_MS; }
      if (many) { if (slow) resting.set(u, nowMs() + SEAT_REST_MS); else resting.delete(u); }
    }
    if (!all || !passed.length) return null;
    for (const b of await Promise.all(passed.map((u) => Promise.resolve().then(() => askSeat(u, root)).catch(() => null)))) {
      if (b && b.root === root && (!accept || await accept(b))) return b;
    }
    return null;
  };
}
