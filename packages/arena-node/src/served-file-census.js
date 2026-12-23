// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE STAMP COUNTS ON A CLAIM: THE CENSUS OF THE SLASH (spec ruling on kanban #6149, comment 19203). That census is the one at the block holding
// the slash's first SLASH marker, so every seat reads the same list however late it reads: a seat of it stamps also after it left, the slashed key
// never does, and a seat that joined later takes no claim without a stamp.

/**
 * The marker height from which a seat judges by the census of the slash; a marker below it is judged as before, by the census a seat read last.
 * null: not named, every marker is judged as before. THE MERGE NAMES testnet4's: a height above the tip by which every seat runs this.
 */
export const SLASH_CENSUS_FROM = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0 });
/** How long one claim waits for a census still being read before it is told to ask again. */
const WAIT_MS = 5000;

/**
 * `from` the marker height above, or null. `idOf(slash)` names the census (the marker block's hash), `read(slash)` -> [{ node hex, base }] or null
 * while it cannot be read here: never another list in its place.
 */
export function createSlashCensus({ from, idOf, read }) {
  const kept = new Map(), reading = new Map();
  const rules = (slash) => Number.isSafeInteger(from) && !(slash.markerHeight < from);
  /** node hex -> its base url (or null), or null: ask again later. */
  async function of(slash) {
    const id = await Promise.resolve(idOf(slash)).catch(() => null);
    if (id === null) return null;
    if (kept.has(id)) return kept.get(id);
    if (!reading.has(id)) {
      reading.set(id, Promise.resolve(read(slash)).catch(() => null).then((list) => {
        reading.delete(id);
        if (!list) return null;
        const census = new Map(list.map((s) => [s.node, s.base]));
        if (kept.size >= 64) kept.delete(kept.keys().next().value);
        kept.set(id, census);
        return census;
      }));
    }
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), WAIT_MS); if (timer.unref) timer.unref(); });
    return Promise.race([reading.get(id), late]).finally(() => clearTimeout(timer));
  }
  return { rules, of };
}
