// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAMILY'S LISTING HAS NO GAP (kanban #5952): GET /games lists per family the newest LISTED_PER_FAMILY versions and the older ones still in
// use (#4019). A page links a version to its parent only through LISTED versions (arena-client games.js familyOf), so a version left out
// between two listed ones splits the family into two tiles. Measured 2026-12-19: Rock Paper Scissors v20 pushed v16 - the version that
// hands the lineage from the old developer key to the release key set - out of the newest four while v14/v15 still had rounds; the lobby
// showed two RPS tiles and the paid rounds sat behind the second. Every version between a family's newest and its oldest listed one is listed.
/**
 * @param {string[][]} families each family's ids, newest first
 * @param {Set<string>} listed ids listed so far; changed in place and returned
 */
export function fillListedGaps(families, listed) {
  for (const f of families) {
    let last = -1;
    for (let i = 0; i < f.length; i++) if (listed.has(f[i])) last = i;
    for (let i = 0; i < last; i++) listed.add(f[i]);
  }
  return listed;
}
