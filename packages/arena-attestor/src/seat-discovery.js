// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ATTESTOR FINDS ITS SEATS FROM THE CENSUS (kanban #3971, #3924 step 6, spec §25A.5: "An attestor daemon takes its seats and peers from
// the chain census of the rounds it attests, not from a list given at start; its keys stay pinned by the game's manifest").
//
// The daemon starts from any nodes it is given (--seats / --nodes: hints, trusted for nothing, as a page's bootstrap). For each round of its
// market whose contract it holds (bytes that hash to the round's id), it builds the round's committee as a page does (arena-client
// committee.js clientCommittee: headers from two agreeing nodes, every census entry's bond proven into them, the set hashed to the round's
// census_root, the beacon off the same headers, the seats' sortition). The seats of that round are then the advertised endpoints of its
// drawn game and settlement nodes, and every endpoint of the checked census joins the nodes the daemon lists rounds from. A round whose
// committee cannot be built (no two nodes agree on the chain, a census that does not hash to the root) keeps the start list and the seats
// that list it - exactly the 1.9 daemon's behaviour (#3921), so a 1.9 network is attested as before.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { endpointRoot, nodeEndpointRefusal, localHostName } from '../../arena-client/src/node-discovery.js';

/** How many nodes the daemon lists rounds from at most: the start list first, then census nodes in the order learned. */
export const NODES_MOST = 32;
/** How many rounds' seats are kept (a round's draw never changes). */
export const ROUNDS_KEPT = 2000;
/** A round whose committee could not be built is tried again after this long. */
export const RETRY_MS = 60_000;

const rootOf = (u) => String(u || '').trim().replace(/(?<!\/)\/+$/, '');

/** Are all of these addresses on this machine or a private network (a devnet)? Then census endpoints there are taken too. */
export function allLocal(urls) {
  const list = (urls || []).filter(Boolean);
  if (!list.length) return false;
  return list.every((u) => { try { return localHostName(new URL(u).hostname); } catch { return false; } });
}

/**
 * PREPUB K-27 (kanban #4877): the node list GET /status may show `asker` (the request's remote address). The daemon listens on 0.0.0.0, and
 * its list holds the operator's own seats (127.0.0.1, LAN addresses); a stranger sees the public ones and a count of the rest, a caller on
 * this machine the whole list. -> { nodes, otherNodes }
 */
export function statusNodes(list, asker) {
  const all = (list || []).filter(Boolean);
  const a = String(asker || '').replace(/^::ffff:/i, '');
  if (a === '127.0.0.1' || a === '::1' || /^127\./.test(a)) return { nodes: all, otherNodes: 0 };
  const shown = all.filter((u) => { try { return !localHostName(new URL(u).hostname); } catch { return false; } });
  return { nodes: shown, otherNodes: all.length - shown.length };
}

/** The https/http root of each census entry's advertised endpoint, by node key (hex): { key -> root }, refused endpoints left out. */
export function endpointsOfCensus(entries, { localOk = false } = {}) {
  const out = new Map();
  for (const e of entries || []) {
    const at = e && e.advert && e.advert.endpoint;
    if (!at || !e.pubkey || nodeEndpointRefusal(at, { localOk })) continue;
    const root = endpointRoot(at);
    if (!root) continue;
    const k = typeof e.pubkey === 'string' ? e.pubkey.toLowerCase() : toHex(e.pubkey);
    if (!out.has(k)) out.set(k, root);
  }
  return out;
}

/**
 * The discovery state. `start` the given nodes (kept first, never dropped); `committeeOf(roundIdHex, contractBytes, nodes)` answers
 * { ok, keys: [hex] (the round's drawn nodes), entries (the checked census) } or { ok: false, why }.
 */
export function seatDiscovery({ start = [], committeeOf, localOk = allLocal(start), most = NODES_MOST, now = Date.now, log = () => {} } = {}) {
  const given = [...new Set(start.map(rootOf).filter(Boolean))];
  const learned = [];                    // census endpoints, in the order first seen
  const seats = new Map();               // round hex -> [root]
  const tried = new Map();               // round hex -> ms of the last failed try
  const running = new Map();             // round hex -> the try in flight
  const nodes = () => [...given, ...learned.filter((u) => !given.includes(u))].slice(0, Math.max(most, given.length));
  const learn = (roots) => {
    let added = 0;
    for (const r of roots) if (!given.includes(r) && !learned.includes(r)) { learned.push(r); added++; }
    return added;
  };
  return {
    nodes,
    /** The seats of a round from its checked census, or null while none is known. */
    seatsOf: (roundIdHex) => seats.get(String(roundIdHex).toLowerCase()) || null,
    /** The round's committee built once (again only RETRY_MS after a failure); answers the seats or null. */
    async learnRound(roundIdHex, contractBytes) {
      const id = String(roundIdHex).toLowerCase();
      if (seats.has(id)) return seats.get(id);
      if (running.has(id)) return running.get(id);
      if (tried.has(id) && now() - tried.get(id) < RETRY_MS) return null;
      const p = (async () => {
        let got;
        try { got = await committeeOf(id, contractBytes, nodes()); } catch (e) { got = { ok: false, why: e && e.message ? e.message : String(e) }; }
        if (!got || !got.ok) { tried.set(id, now()); log({ step: 'committee not built', round: id, why: String((got && got.why) || 'no answer').slice(0, 300), from: nodes().length }); return null; }
        const byKey = endpointsOfCensus(got.entries, { localOk });
        const mine = [...new Set((got.keys || []).map((k) => byKey.get(String(k).toLowerCase())).filter(Boolean))];
        const added = learn([...byKey.values()]);
        seats.set(id, mine); tried.delete(id);
        if (seats.size > ROUNDS_KEPT) seats.delete(seats.keys().next().value);
        log({ step: 'seats from the census', round: id, seats: mine, of: (got.keys || []).length, censusNodes: byKey.size, newNodes: added });
        return mine;
      })().finally(() => running.delete(id));
      running.set(id, p);
      return p;
    },
  };
}

/**
 * THE PAGE'S COMMITTEE, FOR THE DAEMON: clientCommittee over the round's contract with the page's curve - the drawn game and settlement
 * nodes and the census it checked. Loaded lazily, so a daemon on a tree without the client still runs on its start list.
 */
export async function pageCommitteeOf(roundIdHex, contractBytes, nodes, { fetcher = fetch } = {}) {
  const [{ clientCommittee }, { pageCurve }, { decodeRoundContract }] = await Promise.all([
    import('../../arena-client/src/committee.js'), import('../../arena-client/src/page-curve.js'), import('../../arena-protocol/src/contracts.js')]);
  const contract = decodeRoundContract(contractBytes instanceof Uint8Array ? contractBytes : fromHex(String(contractBytes)));
  const got = await clientCommittee(roundIdHex, contract, nodes, { curve: pageCurve, fetcher, compare: false, roles: ['game', 'settlement'] });
  if (!got || !got.ok) return { ok: false, why: (got && got.why) || 'no committee' };
  const keys = [...(got.committees.game || []), ...(got.committees.settlement || [])].map((k) => (typeof k === 'string' ? k : toHex(k)));
  return { ok: true, keys, entries: (got.checkedCensus && got.checkedCensus.entries) || [] };
}
