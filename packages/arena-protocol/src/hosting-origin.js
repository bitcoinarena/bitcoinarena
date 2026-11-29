// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE, ONE ORIGIN (kanban #3977, #3925 step 3, spec §25B.2, §25A.3, §25A.5): a round is played at its hoster's own public address - the
// endpoint of its bonded advertisement, or its newer signed address announcement (§25.3) - by a real navigation, and the game runs top-level
// at that address's origin. A browser keeps storage, service workers, cookies and permissions per origin (scheme, host, port), so an address
// is a hosting address only when its origin answers for this one node:
//
//   - no path: "wss://shared.example/guardian-3" is reached as a path under a host that answers for other nodes too; every node behind that
//     host would get the same origin in the browser, and a game served by one could read and write what another's game kept. Such a node
//     still serves its seat as before, it cannot host (§25B.2: "has to get an address of its own", §25A.5).
//   - no query, fragment or user info, an http(s) or ws(s) URL;
//   - not shared: two node keys whose addresses have one origin host neither (who answers there is the address's operator's choice, not
//     the keys'), whichever of them is the real one.
//
// The rule reads the address a node answers at NOW, which the caller takes from the census and the checked announcements (arena-protocol
// address-announcement.js endpointOf; the page's checked announcements, kanban #3968). This file imports nothing, so the page bundle can
// hold it beside any other module (its top-level names are its own).

/**
 * The hosting origin of one address: { origin: "https://host[:port]" (ws -> http, wss -> https; the default port dropped, the host lower case),
 * why: null } or { origin: null, why }.
 */
export function hostingOriginOf(address) {
  const s = String(address || '').trim();
  let u; try { u = new URL(s); } catch { return { origin: null, why: 'not a URL' }; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return { origin: null, why: 'not an http(s) or ws(s) address' };
  if (u.username || u.password) return { origin: null, why: 'an address with user info cannot host' };
  if (u.search || u.hash || s.includes('?') || s.includes('#')) return { origin: null, why: 'an address with a query or fragment cannot host' };
  if (!u.hostname) return { origin: null, why: 'no host' };
  if (u.pathname.replace(/\/+$/, '') !== '')
    return { origin: null, why: `${u.host}${u.pathname.replace(/\/+$/, '')} is a path under a host shared with other nodes: one node, one origin - it cannot host until it has an address of its own (§25B.2)` };
  const tls = u.protocol === 'https:' || u.protocol === 'wss:';
  return { origin: `${tls ? 'https' : 'http'}://${u.host.toLowerCase()}`, why: null };
}

const hostingKeyHex = (k) => (typeof k === 'string' ? k.toLowerCase() : [...k].map((b) => b.toString(16).padStart(2, '0')).join(''));

/**
 * The hosting origins of a set of nodes: `rows` [{ node (hex or bytes), endpoint (where it answers now) }], answered in the same order as
 * [{ node (hex), endpoint, origin, why }] - origin null with the reason when the address is not an origin of its own or when another node key's
 * address has the same origin (then for each of them). One key named twice is one node.
 */
export function hostingOrigins(rows) {
  const out = (rows || []).map((r) => {
    const node = r && r.node != null ? hostingKeyHex(r.node) : '';
    const endpoint = r && r.endpoint != null ? String(r.endpoint) : null;
    const o = endpoint ? hostingOriginOf(endpoint) : { origin: null, why: 'no address' };
    return { node, endpoint, origin: o.origin, why: o.why };
  });
  const keysAt = new Map();
  for (const r of out) if (r.origin) keysAt.set(r.origin, new Set([...(keysAt.get(r.origin) || []), r.node]));
  for (const r of out) {
    const keys = r.origin ? keysAt.get(r.origin) : null;
    if (keys && keys.size > 1)
      Object.assign(r, { why: `${r.origin} answers for ${keys.size} node keys: one node, one origin - none of them hosts there (§25B.2)`, origin: null });
  }
  return out;
}
