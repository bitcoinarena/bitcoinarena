// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// THE VERSION IN FORCE AT A CENSUS HEIGHT, AND THE FLOOR IT SETS FOR A NEW ROUND (kanban #4189, spec ruling #4393 comment 12726, #3921).
//
// 1. The version in force at a census height is the highest protocol version whose nodes - those listing it in their bonded advertisement -
//    meet the census minimum of every role the draw needs (game, settlement) and hold at least 80 % of the census's bonded capital.
//    Read off one census, the same at every seat; nothing in it is the round's own (no bond_min, no role floor a creator writes): a key
//    counts at the network's default bond_min, the census minimum is the network's genesis census_min_nodes.
// 2. A NEW round (one a seat does not hold yet) is taken only if it names that version or a higher one the seat speaks.
// 4. A round of a series or grid published at an older version keeps it while its census height is less than SERIES_RUN_OUT_BLOCKS after
//    the height a newer version came into force: equivalently, while the version in force SERIES_RUN_OUT_BLOCKS before its census height
//    is not above the version it names.
// A door rule, no protocol version and no height of its own.
import { genesisFor } from './genesis.js';
import { bondMinDefaultSats } from './census-median.js';
import { toHex } from './hash.js';

export const IN_FORCE_CAPITAL_BPS = 8000n;
export const IN_FORCE_ROLES = Object.freeze(['game', 'settlement']);
export const SERIES_RUN_OUT_BLOCKS = 1008;

const keyOf = (e) => {
  const k = e && (e.pubkey || (e.advert && e.advert.nodePubkey));
  return k instanceof Uint8Array ? toHex(k) : (typeof k === 'string' ? k.toLowerCase() : null);
};

/**
 * THE VERSION IN FORCE: `entries` the census at one height read at a version every serving node speaks (each with pubkey, bondSats, roles,
 * advert.protocolVersions - the newest advertisement's), `network` its name, `versions` the versions to ask (the seat's own).
 * -> { version: number | null, why } - null when no version meets both parts (then there is no floor).
 */
export function versionInForce(entries, { network, versions }) {
  const g = genesisFor(network);
  const minimum = g && Number.isInteger(g.censusMinNodes) && g.censusMinNodes > 0 ? g.censusMinNodes : null;
  if (minimum === null) return { version: null, why: `${network} names no census minimum` };
  const floor = bondMinDefaultSats(network);
  // one row per node key: its bonds summed, its roles and listed versions joined
  const nodes = new Map();
  for (const e of entries || []) {
    const k = keyOf(e);
    if (!k) continue;
    const n = nodes.get(k) || { bond: 0n, roles: new Set(), versions: new Set() };
    try { n.bond += BigInt((e && e.bondSats) || 0); } catch { /* an unreadable amount counts nothing */ }
    for (const r of (e && e.roles) || []) n.roles.add(r);
    for (const v of (e && e.advert && e.advert.protocolVersions) || e.protocolVersions || []) n.versions.add(Number(v));
    nodes.set(k, n);
  }
  let all = 0n;
  for (const n of nodes.values()) all += n.bond;
  if (all <= 0n) return { version: null, why: 'that census holds no bonded capital' };
  const tried = [];
  for (const v of [...new Set(versions || [])].map(Number).filter(Number.isInteger).sort((a, b) => b - a)) {
    const listing = [...nodes.values()].filter((n) => n.versions.has(v));
    const short = IN_FORCE_ROLES.map((r) => [r, listing.filter((n) => n.roles.has(r) && n.bond >= floor).length]).filter(([, have]) => have < minimum);
    let held = 0n;
    for (const n of listing) held += n.bond;
    const bps = (held * 10000n) / all;
    if (!short.length && bps >= IN_FORCE_CAPITAL_BPS) return { version: v, bps: Number(bps), why: null };
    tried.push(`${v}: ${short.length ? short.map(([r, have]) => `${have} ${r} node(s) of ${minimum}`).join(', ') : ''}${short.length && bps < IN_FORCE_CAPITAL_BPS ? ', ' : ''}${bps < IN_FORCE_CAPITAL_BPS ? `${Number(bps) / 100} % of the capital` : ''}`);
  }
  return { version: null, why: `no version is in force (${tried.join('; ') || 'none asked'})` };
}

/**
 * MAY A SEAT TAKE THIS NEW ROUND AT THE VERSION IT IS WRITTEN AT: `written` the contract's protocolVersion, `inForce` the version in force at
 * its census height (null: no floor), and for a round of a series or grid `inForceBefore` the version in force SERIES_RUN_OUT_BLOCKS before
 * its census height (undefined/null: not known, no run-out). -> null when taken, else the refusal's words.
 */
// `gameMost` (kanban #4502, ruling 13892): the highest version the round's game version speaks - a round at it is taken below a newer version in force
export function writtenVersionRefusal({ written, inForce, series = false, inForceBefore = null, gameMost = null }) {
  const v = Number(written);
  if (!Number.isInteger(inForce) || v >= inForce) return null;
  if (Number.isInteger(gameMost) && gameMost < inForce && v >= gameMost) return null;
  if (series && Number.isInteger(inForceBefore) && inForceBefore <= v) return null;   // published before a newer version came in: still running out
  return `round written at version ${v}, the version in force at its census height is ${inForce}`
    + (series ? ` (a series published at an older version runs out within ${SERIES_RUN_OUT_BLOCKS} blocks of a newer one coming into force)` : '');
}
