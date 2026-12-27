// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERSION IN FORCE AT A HEIGHT IS READ FROM ONE CENSUS (kanban #5939, spec ruling of 2026-12-19 on #3921 / #4393).
//
// Measured on testnet4 at tip 167174: a seat read the version in force in two ways. The round and series door and the duty poster read
// it off the round census of the height (42 in force from census height 167168, listed by 81.88 % of 5,520,000 sat). The new-round tip
// floor (#4803), protocol 42's gateway-seating rule (#5109), the served-file slash (#5192) and the ballot depth (#5242) read it off the
// chain's own census (census.js chainCensusContract: the lowest version, the network's default bond_min per output), where 42 was listed
// by 73.22 % of 6,070,000 sat and only 39 passed - so one seat applied rounds at 42 and seat rules at 39 at the same height. The two
// censuses differed in which entries count:
//   - the chain census is read at the lowest version, so it keeps every bonded node whatever it lists; the round census is read at
//     IN_FORCE_READ_VERSION, which every build of the line speaks, so a node whose advertisement does not list it is not in it
//     (13 nodes, 650,000 sat, none of them listing a version above 20);
//   - the chain census drops each output below the network's default bond_min; the round census has no floor of its own
//     (3 outputs, 100,000 sat).
// RULED: there is one version in force at a height, and every rule reads it from the round census - the census a round with that
// census height is seated from. Capital that seating does not count holds no version back.
//
// This file is that one read. `inForceCensusContract` is the one census it is read from, `ofRound` reads it from the chain view of a
// round at the door (as before), `atHeight` reads the same census off the seat's own chain for a rule that names no round, and `atTip`
// is `atHeight` at a moving height with the last answer standing while the next one is read.
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { networkOf, SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { versionInForce } from '../../arena-protocol/src/version-in-force.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

/** The version the census is read at: every build of the line speaks it (#4189). */
export const IN_FORCE_READ_VERSION = 27;

/**
 * THE CENSUS THE VERSION IN FORCE AT `height` IS READ FROM: the round census there - the network's own depth rule, read at
 * IN_FORCE_READ_VERSION, no floor of a round's own. `of`: a round's contract at the door (its series and view are the round's; the
 * fields the census is derived from are these all the same). -> a contract for censusOfView / roster.censusFor, null on a network this
 * build has no genesis for.
 */
export function inForceCensusContract({ networkId, height, of = null }) {
  const network = networkId instanceof Uint8Array ? networkOf(networkId) : null;
  const g = network ? genesisFor(network) : null;
  if (!g) return null;
  return { ...(of || {}), networkId, censusHeight: Number(height), censusConfirmations: g.censusConfirmations, bondMinSats: 0n, protocolVersion: IN_FORCE_READ_VERSION };
}

/** The version in force a census's entries give (version-in-force.js), null when none is. */
export const versionOfCensus = (entries, networkId) => versionInForce(entries, { network: networkOf(networkId), versions: SUPPORTED_PROTOCOL_VERSIONS }).version;

/**
 *   given(contract, height)      a test's own answer, asked instead of every read below (sync or async)
 *   roundCensus(contract, height) the census of inForceCensusContract read from a round's chain view, synchronously:
 *                                { ok, entries } | { ok: false, pending } (roster.censusFor)
 *   heightCensus(netHex, height)  the same census read off the seat's own chain: its entries, null when it cannot be read (async)
 *   netHex()                      the seat's own chain's network id (hex), null with no chain
 *   keep                          heights kept (a height's census does not move once buried)
 *   pendingMs                     how long a first read at the tip is waited for before the answer is { pending: true }
 */
export function createInForceRead({ given = null, roundCensus = null, heightCensus = null, netHex = () => null, keep = 64, pendingMs = 5000 }) {
  // THE ONE READ OFF THE SEAT'S OWN CHAIN -> the version | null (none in force) | undefined (not readable now)
  const read = async (net, h) => {
    if (typeof heightCensus !== 'function') return undefined;
    let entries = null; try { entries = await heightCensus(net, h); } catch { entries = null; }
    return Array.isArray(entries) ? versionOfCensus(entries, fromHex(net)) : undefined;
  };

  // AT A ROUND'S DOOR (the written-version floor, the duty poster): the round's own chain view, synchronously
  // -> the version | null | { pending: true }
  const ofRound = given || ((contract, height) => {
    if (typeof roundCensus !== 'function' || !(height > 0) || !contract || !(contract.networkId instanceof Uint8Array)) return null;
    let c;
    try { c = roundCensus(contract, height); } catch { return null; }
    if (!c || !c.ok) return c && c.pending ? { pending: true } : null;
    return versionOfCensus(c.entries, contract.networkId);
  });

  // AT ONE HEIGHT OF THE SEAT'S OWN CHAIN, each height read once and kept -> the version, null when none or not known
  const kept = new Map();
  const atHeight = async (height) => {
    const h = Number(height);
    if (!Number.isSafeInteger(h) || h < 0) return null;
    const net = netHex();
    if (!net) return null;
    if (given) { let v = null; try { v = await given({ networkId: fromHex(net) }, h); } catch { v = null; } return Number.isInteger(v) ? v : null; }
    const k = `${net}:${h}`;
    if (kept.has(k)) return kept.get(k);
    const v = await read(net, h);
    if (v === undefined) return null;
    if (kept.size >= keep) kept.delete(kept.keys().next().value);
    kept.set(k, v);
    return v;
  };

  // AT A HEIGHT NEAR THE TIP, ASKED ON EVERY NEW ROUND: one read per height for all rounds; while the next height is read the last answer
  // stands -> the version | null | { pending: true }
  const now = new Map();   // network hex -> { ref, v, p }
  const atTip = async (contract, ref) => {
    if (given) return given(contract, ref);
    const net = toHex(contract.networkId);
    if (typeof heightCensus !== 'function' || net !== netHex()) return null;
    let k = now.get(net);
    if (!k || k.ref !== ref) {
      const prev = k;
      const p = read(net, ref).then((v) => (Number.isInteger(v) ? v : null), () => null);
      const next = { ref, v: prev ? prev.v : undefined, p };
      now.set(net, next);
      p.then((v) => { if (Number.isInteger(v)) next.v = v; else if (next.v === undefined) next.v = null; });
      k = next;
    }
    if (k.v !== undefined) return k.v;
    return Promise.race([k.p, new Promise((r) => setTimeout(() => r({ pending: true }), pendingMs).unref())]);
  };

  // FOR THE BALLOT'S DEPTH RULE (#5242 Q1), by a network it is asked for -> the version | null | undefined (cannot be read yet: nobody guesses)
  const forBallot = async (net, height) => {
    const h = Number(height);
    if (given) { try { const r = await given({ networkId: fromHex(net) }, h); return Number.isInteger(r) ? r : (r === null ? null : undefined); } catch { return undefined; } }
    if (typeof heightCensus !== 'function') return null;   // no census to read: the height rule alone
    return read(String(net).toLowerCase(), h);
  };

  return { ofRound, atHeight, atTip, forBallot };
}
