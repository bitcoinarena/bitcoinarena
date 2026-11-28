// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NAME IS CHECKED WHERE IT RESOLVES, WHEN THE CONNECTION IS MADE (kanban #3133, wf1489 refute of #3082/#3124): the address book's name
// rule (peerEndpointRefusal, localHostName) is a fixed list - it refuses IP literals, localhost, local suffixes and the known rebinding
// names, but cannot know where any other name resolves. A bond committing http://x.lacolhost.com:18777/lnurlp, http://localh.st:18777/... or
// its own domain with an A record of 127.0.0.1 passed it, and every honest seat sent GET <that>/<door> to its own loopback service.
//
// This module gives the process's fetch and WebSocket (Node's own undici: globalThis.fetch, globalThis.WebSocket, and the keep-alive Agent
// fetch-routes.js makes) a connect-time lookup: a NAME that resolves to a loopback, private, link-local, CGNAT, ULA or reserved address
// (public-fetch internalAddress) fails the connection. Not checked (the name rule decides those, and a devnet needs them):
//   - IP literals (no lookup happens) and names the name rule already calls local (localhost, *.local, a single label, *.nip.io ...);
//   - every name while this node runs local seats (setDialLocalOk - the address book's own localOk; ARENA_LOCAL_SEATS=1 before it is set);
//   - the targets the operator chose: the hosts on the right of ARENA_ROUTE_MAP and FM_WS_API_CONNECT_OVERRIDES, and ARENA_DIAL_INTERNAL_OK
//     (a comma list of host names the operator's own services sit behind on a private address);
//   - a tailnet name (*.ts.net) on a tailnet address (100.64/10, fd7a:115c:a1e0::/48): live seats announce those and MagicDNS answers them.
import { lookup as dnsLookup } from 'node:dns';
import { internalAddress } from './public-fetch.js';
import { localHostName } from '../../arena-client/src/node-discovery.js';
import { createPeerDialer, dialerAgent, parseFallbackProxies } from './peer-dial.js';   // kanban #3934

let localOkFn = () => process.env.ARENA_LOCAL_SEATS === '1';
/** The node's own "local seats" rule (server.js passes the address book's): while it says true, no resolved address is refused. */
export function setDialLocalOk(fn) { localOkFn = typeof fn === 'function' ? fn : () => !!fn; }

const hostOf = (u) => { try { return new URL(String(u).replace(/^ws(s?):/i, 'http$1:')).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, ''); } catch { return null; } };
/** The host names the operator named as its own targets (route map and override right sides, ARENA_DIAL_INTERNAL_OK). */
export function operatorHosts(env = process.env) {
  const out = new Set();
  for (const v of [env.ARENA_ROUTE_MAP, env.FM_WS_API_CONNECT_OVERRIDES]) {
    for (const pair of String(v || '').split(',')) { const i = pair.indexOf('='); if (i > 0) { const h = hostOf(pair.slice(i + 1).trim()); if (h) out.add(h); } }
  }
  for (const h of String(env.ARENA_DIAL_INTERNAL_OK || '').split(',').map((x) => x.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean)) out.add(h);
  return out;
}

const tailnetAddress = (a) => { const s = String(a).toLowerCase(); return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s) || s.startsWith('fd7a:115c:a1e0:'); };

/** Why `hostname` may not be dialed at the resolved `addresses` ([{ address }]), or null. */
export function resolvedRefusal(hostname, addresses, { localOk = false, operator = operatorHosts() } = {}) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (localOk || !h || h === 'localhost' || localHostName(h) || operator.has(h)) return null;
  const tailnet = h.endsWith('.ts.net');
  const bad = (addresses || []).find((x) => internalAddress(x.address) && !(tailnet && tailnetAddress(x.address)));
  return bad ? `${h} resolves to ${bad.address}, a loopback or private address` : null;
}

let operatorKept = null;
/** A dns.lookup that fails the connection when the name resolves to an internal address (resolvedRefusal). */
export function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const opts = typeof options === 'number' ? { family: options } : { ...(options || {}) };
  dnsLookup(hostname, opts, (err, address, family) => {
    if (err) { callback(err); return; }
    const list = Array.isArray(address) ? address : [{ address, family }];
    let localOk = false; try { localOk = !!localOkFn(); } catch { localOk = false; }
    const why = resolvedRefusal(hostname, list, { localOk, operator: operatorKept || (operatorKept = operatorHosts()) });
    if (why) { callback(Object.assign(new Error(`not dialed: ${why} (kanban #3133)`), { code: 'EARENA_INTERNAL_ADDRESS', hostname })); return; }
    callback(null, address, family);
  });
}

// AND A PEER NOT REACHED DIRECTLY IS DIALED THROUGH A FALLBACK EGRESS (kanban #3934, peer-dial.js): the process's one dialer - direct with
// the guarded lookup above, then WARP or Tor on a failure at connect. arena.conf fallback_proxies (ARENA_FALLBACK_PROXIES) off: the connect
// options as before #3934, Node's own connector with the guarded lookup.
let dialerKept = null;
/** The process's peer dialer (created on first use from the environment). */
export function peerDialer() {
  return dialerKept || (dialerKept = createPeerDialer({ lookup: guardedLookup, operator: () => operatorKept || (operatorKept = operatorHosts()) }));
}
const fallbackOff = () => parseFallbackProxies(process.env.ARENA_FALLBACK_PROXIES).off;
/** The connect option every Agent of this process takes (fetch-routes.js keepAliveDispatcher adds it to its own): the dialer's connector. */
export const dialConnect = () => (fallbackOff() ? { lookup: guardedLookup } : peerDialer().connect);
/** The agent a `ws` package dial takes (new WebSocket(url, { agent: peerWsAgent(url) })): its connection made by the same dialer. */
const wsAgents = {};
export function peerWsAgent(url) {
  if (fallbackOff()) return undefined;
  const secure = /^(wss|https):/i.test(String(url));
  return wsAgents[secure] || (wsAgents[secure] = dialerAgent(peerDialer(), secure));
}

// INSTALLED ONCE, AS THE PROCESS'S OWN DISPATCHER: Node's fetch and WebSocket read it at every call. Reading globalThis.WebSocket loads
// Node's undici and makes its Agent, whose class makes ours (no undici package is shipped).
const SYM = Symbol.for('undici.globalDispatcher.1');
function install() {
  try {
    if (globalThis[SYM] && globalThis[SYM].arenaDialGuard) return;
    void globalThis.fetch; void globalThis.WebSocket;
    const g = globalThis[SYM];
    if (!g || typeof g.constructor !== 'function') return;
    const agent = new g.constructor({ connect: dialConnect() });
    agent.arenaDialGuard = true;
    globalThis[SYM] = agent;
  } catch (e) { console.error(`[dial-guard] not installed: ${e.message}`); }
}
install();
