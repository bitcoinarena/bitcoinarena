// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE STAMP COUNTS ON A CLAIM: THE CENSUS OF THE SLASH (spec ruling on kanban #6149, comment 19203). That census is the one at the block holding
// the slash's first SLASH marker, so every seat reads the same list however late it reads: a seat of it stamps also after it left, the slashed key
// never does, and a seat that joined later takes no claim without a stamp.

/** How long one claim waits for a census still being read before it is told to ask again. */
const WAIT_MS = 5000;

/**
 * `idOf(slash)` names the census (the marker block's hash), `read(slash)` -> [{ node hex, base }] or null while it cannot be read here: never
 * another list in its place.
 */
export function createSlashCensus({ idOf, read }) {
  const kept = new Map(), reading = new Map();
  /** { id, seats: node hex -> its base url (or null) }, or null: ask again later. */
  return async function of(slash) {
    const id = await Promise.resolve(idOf(slash)).catch(() => null);
    if (id === null) return null;
    if (kept.has(id)) return { id, seats: kept.get(id) };
    if (!reading.has(id)) {
      reading.set(id, Promise.resolve(read(slash)).catch(() => null).then((list) => {
        reading.delete(id);
        if (!list) return null;
        const seats = new Map(list.map((s) => [s.node, s.base]));
        if (kept.size >= 64) kept.delete(kept.keys().next().value);
        kept.set(id, seats);
        return { id, seats };
      }));
    }
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), WAIT_MS); if (timer.unref) timer.unref(); });
    return Promise.race([reading.get(id), late]).finally(() => clearTimeout(timer));
  };
}
