// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7968: WHO COUNTS AS A NODE OF THE NETWORK, READ ON THE NETWORK'S OWN TERMS. A round's contract chooses its bond_min (which has
// only a floor), its depth and its version; a census derived with them can be made to hold one node, whose one yes would then be
// "enough". Here a round only says WHERE to look (network, census height): the census is read at the version in force there, at the
// bond_min floor in force at that height (never under the default) and at the usual depth; a round naming a version above the one in
// force is passed over. A round's own version never decides who counts: below protocol 30 the floor counts only bonds declaring a value.
// THE ROUNDS ARE ONES THIS NODE HOLDS: the version and the census are read for them outside the budget of rounds handed in from outside
// (roster.js FOREIGN_DERIVE_MAX), which a stranger's requests can use up, and each reading is kept under the block at the census height.
import { decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { bondMinDefaultSats } from '../../arena-protocol/src/census-median.js';
import { inForceCensusContract, versionOfCensus } from './in-force-read.js';

export const CENSUS_DEPTH = 6;          // the depth the duty's rounds name (duty-poster.js DUTY_TEMPLATE)
export const HEIGHTS_PER_CALL = 6;      // a floor not kept yet costs a census per notice point: one call reads this many heights at most
export const VERSIONS_PER_CALL = 24;    // the version in force is a census per height too: read for this many heights at most
export const ROWS_LOOKED = 400;
export const WINDOW_KEPT_MS = 2000;    // the rounds found are used again this long, while the rows are the same and every view was read
export const ASKS_WITHOUT_BLOCK = 2;   // a height whose view has no block is asked at most this often in one call
export const READINGS_KEPT = 64;       // heights whose keys are kept in memory, the oldest goes first
export const VERSIONS_KEPT = 2000;     // versions in force kept per height: a version ahead takes none of the 64 above
export const FAILED_SKIPS = 3;         // a key reading that failed is not tried again in this many calls: other heights get their turn
// HOW FAR BELOW THE TIP A CENSUS IS STILL THE NETWORK'S: 24 h of served rounds a purchase names, up to 48 h from a day grid's census
// to the end of its rounds (432 blocks together), and a day more for blocks that come faster than one in ten minutes.
export const WINDOW_BLOCKS = 576;

const HASH_OF_BLOCK = new WeakMap();
const hashAt = (view, height) => {
  const b = view && !view.pending && Array.isArray(view.blocks) ? view.blocks[height - view.firstHeight] : null;
  if (!b || !(b.header instanceof Uint8Array)) return null;
  let h = HASH_OF_BLOCK.get(b);
  if (!h) { h = toHex(blockHashOf(b.header)); HASH_OF_BLOCK.set(b, h); }
  return h;
};

// rows(): contract blobs, newest first; chainFor({ contract, roundIdBytes }) -> the round's chain view; censusFor(rid, contract) -> a
// census of a held round (never one of the budgeted reads); floorFor(contract, rid) -> { inForce, unread: notice points not read } | null (none read); given(contract, height) -> a
// test's own version in force, asked instead of the census; keysName(height) -> the census keys a reading at that height depends on
export function networkCensus({ rows, chainFor, censusFor, floorFor, given = null, keysName = () => '', now = () => Date.now() }) {
  // network, census height, the block there -> node keys; and, in a map of its own, the version in force there. A failed
  // or pending reading is in neither. The floor in force is read from the blocks up to that height, which the block's hash commits to.
  const memory = new Map(), inForceVersions = new Map(), failed = new Map();
  let call = 0;
  const keep = (map, most, key, value) => { if (!map.has(key) && map.size >= most) map.delete(map.keys().next().value); map.set(key, value); };
  const versionOf = (c, rid, height) => {
    if (given) return given(c, height);
    const posted = inForceCensusContract({ networkId: c.networkId, height, of: c });
    const census = posted ? censusFor(rid, posted) : null;
    return census && census.ok ? versionOfCensus(census.entries, c.networkId) : null;
  };
  const keysOf = (c, rid, version) => {
    const own = { ...c, protocolVersion: version, censusConfirmations: CENSUS_DEPTH };
    const floor = floorFor({ ...own, bondMinSats: 0n }, rid);   // the median over every bond, whatever the round names
    // A NOTICE POINT UNREAD: the floor in force is then the lowest median of the points read, or lower. At or under the default that settles it, the
    // default is what counts. Above it the floor is not known: no census yet, for a guess on either side counts nodes the network does not draw
    const least = bondMinDefaultSats(networkOf(c.networkId) || 'mainnet');   // never under it: the page counts at the lowest one of its checked rounds that is not under it (committee.js)
    if (!floor || floor.inForce === null || (floor.unread && floor.inForce > least)) return null;
    const census = censusFor(rid, { ...own, bondMinSats: floor.inForce > least ? floor.inForce : least });
    if (!census || !census.ok || !Array.isArray(census.entries) || !census.entries.length) return null;
    return new Set(census.entries.map((e) => toHex(e.pubkey).toLowerCase()));
  };
  // THE ROUNDS WHOSE CENSUS HEIGHT LIES WITHIN THE WINDOW BELOW THE TIP, highest census height first; the tip is the highest block any
  // view read here reaches. A height not mined yet has no block and one of long ago is below the window: neither is counted, so neither
  // uses up what one call may read. The rows stay the newest ROWS_LOOKED: the store has no index by census height.
  let lastFound = null, lastTip = 0;
  const inWindow = () => {
    const blobs = rows(ROWS_LOOKED).map((blob) => new Uint8Array(blob)), t = now();
    const same = blobs.length ? `${blobs.length}:${toHex(blobs[0])}:${toHex(blobs[blobs.length - 1])}` : '';
    if (lastFound && lastFound.same === same && t >= lastFound.at && t - lastFound.at <= WINDOW_KEPT_MS) return lastFound.found;
    const read = [], found = [], hashes = new Map(), without = new Map(), views = [], late = [];
    let tip = 0, unread = false;
    for (const blob of blobs) {
      try { const c = decodeRoundContract(blob); read.push({ c, height: Number(c.censusHeight) }); } catch { /* says nothing */ }
    }
    for (const r of read.sort((a, b) => b.height - a.height)) {
      if (r.height < tip - WINDOW_BLOCKS) break;
      try {
        const rid = roundIdOf(r.c), h = `${toHex(r.c.networkId)}:${r.height}`;
        let hash = hashes.get(h);
        if (!hash) {
          const asked = without.get(h) || 0;
          if (asked >= ASKS_WITHOUT_BLOCK) { late.push({ c: r.c, rid, height: r.height, h }); continue; }
          without.set(h, asked + 1);
          const view = chainFor({ contract: { ...r.c, censusConfirmations: CENSUS_DEPTH }, roundIdBytes: rid });
          if (view && !view.pending && Array.isArray(view.blocks)) { tip = Math.max(tip, view.firstHeight + view.blocks.length - 1); views.push({ view, of: toHex(r.c.networkId) }); }
          else unread = true;
          hash = hashAt(view, r.height);
          if (hash) hashes.set(h, hash);
        }
        if (hash) found.push({ c: r.c, rid, height: r.height, hash });
        else late.push({ c: r.c, rid, height: r.height, h });
      } catch { unread = true; /* this round says nothing */ }
    }
    // a height whose own rounds showed no block may stand in the view of a round at another height: two rounds without a view hide no other one
    if (late.length) {
      for (const r of late) {
        if (!hashes.has(r.h)) hashes.set(r.h, views.map((v) => (r.h.startsWith(v.of) ? hashAt(v.view, r.height) : null)).find(Boolean) || null);
        if (hashes.get(r.h)) found.push({ c: r.c, rid: r.rid, height: r.height, hash: hashes.get(r.h) });
      }
      found.sort((a, b) => b.height - a.height);
    }
    if (tip) lastTip = tip;
    const inside = found.filter((r) => r.height >= tip - WINDOW_BLOCKS);
    lastFound = unread ? null : { same, at: t, found: inside };
    return inside;
  };
  // the distinct censuses (as node key sets) of those rounds, highest census height first, at most `most`. A call that finds none answers
  // the newest one found before, while its height is within the window below the tip last seen: a view not read at the moment stops no one
  let before = null;
  const keySets = (most = 6) => {
    const out = [], seen = new Set(), tried = new Set(), versions = new Map();
    call++;
    try {
      const rounds = inWindow();
      // another block stands at its height now: that census is of a branch that was left
      if (before && rounds.some((r) => r.height === before.height && r.hash !== before.hash && toHex(r.c.networkId) === before.net)) before = null;
      for (const { c, rid, height, hash } of rounds) {
        if (out.length >= most) break;
        try {
          const at = `${toHex(c.networkId)}:${height}:${hash}:${keysName(height)}`;
          let version = inForceVersions.has(at) ? inForceVersions.get(at) : versions.get(at);
          if (version === undefined) {
            if (versions.size >= VERSIONS_PER_CALL || tried.size >= HEIGHTS_PER_CALL) continue;
            versions.set(at, null);
            version = versionOf(c, rid, height);
            versions.set(at, version);
            if (Number.isInteger(version)) keep(inForceVersions, VERSIONS_KEPT, at, version);
          }
          if (!Number.isInteger(version) || !(Number(c.protocolVersion) <= version)) continue;
          let keys = memory.get(at);
          if (!keys) {
            // one reading per block and call, and a bounded number of them
            if (tried.has(at) || tried.size >= HEIGHTS_PER_CALL || call - (failed.get(at) ?? -Infinity) <= FAILED_SKIPS) continue;
            tried.add(at);
            try { keys = keysOf(c, rid, version); } catch { keys = null; }
            if (!keys) { keep(failed, VERSIONS_KEPT, at, call); continue; }
            failed.delete(at);
            keep(memory, READINGS_KEPT, at, keys);
          }
          const sig = [...keys].sort().join();
          if (!seen.has(sig)) { seen.add(sig); if (!out.length) before = { keys, height, net: toHex(c.networkId), hash }; out.push(keys); }
        } catch { /* this round says nothing */ }
      }
    } catch { /* no rounds readable: none */ }
    if (!out.length && before && before.height >= lastTip - WINDOW_BLOCKS) out.push(before.keys);
    return out;
  };
  return { keySets, newest: () => keySets(1)[0] || null };
}
