// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT'S OWN FETCHES, ROUTED AND CAPPED (measured 2026-10-13 ~13:2xZ on the test host: each of the 7 testnet4 seats
// held 770-910 established HTTPS connections to its own host's Tailscale address - its peers' public URLs, test-host.tail...ts.net
// /guardian-N and /fed2-N, reached through tailscaled for every call, and Node's fetch opens a new connection for every request in
// flight to an origin, with no cap. With the test host's B nodes slow behind a satellite link the pools grew without end and, through
// the fed2 forwarder, held 4,589 connections open to the test host, clogging the link federation B itself needed.)
//
//   ARENA_ROUTE_MAP              "public prefix=direct prefix,...": a URL starting with the public prefix is fetched at the direct
//                                one instead (the longest prefix wins), e.g. https://seat.example.com/guardian-2=http://127.0.0.1:31231
//   ARENA_FETCH_MAX_PER_ORIGIN   requests in flight per origin at once (default 8); more wait their turn instead of opening more
//   ARENA_FETCH_TIMEOUT_MS       a request that brings no signal of its own is aborted after this (default 30 000); a host that
//                                did not resolve (ENOTFOUND) is not dialed again for as long
//   ARENA_FETCH_KEEPALIVE_MS     how long an idle connection to a peer is kept for its next request (default 30 000; 0 = Node's own 4 s)
//   ARENA_CHAIN_MAX_IN_FLIGHT    requests in flight to each chain source of ARENA_BITCOIND_URL (default 8), instead of the per-origin cap
// kanban #3133: every connection this process opens checks where a name resolves
import { dialConnect, nativeGlobalAgent } from './dial-guard.js';
import { windowCounts } from './peer-dial.js';   // kanban #4064
import { setImmediate as nextTurn } from 'node:timers/promises';

export function parseRoutes(text) {
  return String(text || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf('=');
    return i > 0 ? [x.slice(0, i).replace(/(?<!\/)\/+$/, ''), x.slice(i + 1).replace(/(?<!\/)\/+$/, '')] : null;
  }).filter(Boolean).sort((a, b) => b[0].length - a[0].length);
}

/** The URL a seat really fetches: the longest route whose prefix the URL starts with (at a path boundary), else the URL itself. */
export function routed(url, routes) {
  const s = String(url);
  for (const [from, to] of routes) {
    if (s === from || s.startsWith(from + '/') || s.startsWith(from + '?')) return to + s.slice(from.length);
  }
  return s;
}

// A SEAT'S OWN FETCH FOLLOWS NO REDIRECT UNLESS ITS CALLER ASKS FOR ONE (kanban #3107, #3108; wf1489 refute of #2856/#3082/#3090/#3093):
// the address book refuses a census endpoint on a loopback or private host, with a query or more than one path segment - but only the
// URL as dialed was checked. A bonded node committed a PUBLIC endpoint the book takes and answered every door with a 302 to
// http://127.0.0.1:18777/lnurlp/tips/cb?amount=1000&x=, and every honest seat that gathered federation records (and every other peer read
// through this fetch: seating, claims, founding, the duty poster, pulls) followed it to its own loopback service, path and query the
// attacker's. A seat's doors need no redirect (public-fetch.js), seats advertise https/wss, and the fixed services the seat reads (esplora,
// the price feed, bitcoind, lnd) answer in place: a call that names no `redirect` is made with redirect: 'error' - a 3xx is no answer.
// A caller that follows redirects by hand (public-fetch.js checkedFetch: 'manual') or knows its host redirects (app-fetch.js) says so.
export const PEER_REDIRECT = 'error';
export const noRedirect = (init) => (init && init.redirect ? init : { ...(init || {}), redirect: PEER_REDIRECT });

/** A fetch that routes, caps the requests in flight per origin, and times out a request that brings no signal. */
// WHICH CODE ASKS A LANE SO OFTEN (kanban #4064: a seat opened 330-410 connections a second to one peer host and its log could not say which
// loop asked): every LANE_REPORT_MS a lane asked LANE_REPORT_FROM times or more is logged with its failures and the call sites that asked.
export const LANE_REPORT_MS = 60000;
export const LANE_REPORT_FROM = 300;

export const UNRESOLVED_KEPT_MOST = 4096;   // kanban #4603: hosts kept as unresolved at most (as peer-dial.js HOSTS_KEPT_MOST)

// ONE LANE PER SEAT, NOT PER HOST (measured 2026-10-13 ~20:45Z: the 7 test host seats answer behind one host,
// tn4.bitcoin-arena.io/guardian-N, so a second-host seat had 8 requests in flight to all seven together; over the ship's link the queue
// grew and its seating agent stopped signing PRESENTs - 4 present of 9 drawn, no certificate): the host and the first path segment
// - read off the address as CALLED (before routing), and only for a public https host, where seats sit behind one host by path
// prefix (/guardian-N, /fed2-N); a seat's direct address (http://ip:port) is one lane, as before
export const laneOf = (u) => { const x = new URL(u); if (x.protocol !== 'https:') return x.origin; const seg = x.pathname.split('/').filter(Boolean)[0] || ''; return `${x.origin}/${seg}`; };

// THE SEAT'S OWN CHAIN SOURCE HAS A LANE CAP OF ITS OWN (kanban #5530, measured 2026-12-18 on the seat host: a restarted seat held 285 chain
// view keys, and every bitcoind call - getblockcount, the beacon's headers, 500-call hash batches, 16 MB block batches - went through the one
// lane ARENA_FETCH_MAX_PER_ORIGIN=2 set for the peers. The 30 s timeout counts the wait in the queue: at 14:58:56Z 280 view reads failed at
// once on "did not answer getblockcount: aborted due to timeout", each rested a minute, and the seat drew its committees 25-35 min after its
// start; the other host's seats, 8 lanes, drew in ~9 min). ARENA_CHAIN_MAX_IN_FLIGHT, 8 by default; Bitcoin Core serves 16 RPC threads.
export const CHAIN_MAX_IN_FLIGHT = 8;

// A HELD LOOP LEAVES A PEER'S CLOSE UNREAD (kanban #6041), and the next request would go out on the closed connection. undici drops an idle
// connection 2 s before the time its peer names, so only a longer hold can leave one in the pool (measured: 2.1 s against a peer that
// closes at the 5 s it names, 3.1 s against a seat, which closes at 6 s). A busy seat's turns reach about 1 s and must not count.
const HELD_MS = 1500;
const LOOK_MS = 250;

/** Returns a function that answers the wait for those closes to be read, or null when there is nothing to wait for. */
function holdWatch() {
  let seen = performance.now();
  let reading = null;
  const look = () => {
    const now = performance.now();
    if (now - seen > HELD_MS) {
      // Two turns always include one read of the sockets. One is not enough on every Node: undici 7.30 adds a turn of its own, 7.8 and 7.16 none
      const mine = reading = nextTurn().then(() => nextTurn()).then(() => { if (reading === mine) reading = null; });
    }
    seen = now;
  };
  setInterval(look, LOOK_MS).unref();
  // After a hold the due timers run in the order of their time, so a request can come before the look. It looks only after a hold: moving
  // `seen` without one would keep short holds with no timer between them from adding up
  return () => { if (performance.now() - seen > HELD_MS) look(); return reading; };
}

export function cappedFetch(inner, { routes = [], maxPerOrigin = 8, timeoutMs = 30000, dispatcher = null, reportMs = LANE_REPORT_MS, reportFrom = LANE_REPORT_FROM, log = (l) => console.log(l) } = {}) {
  const laneMax = new Map();   // lane -> its own cap (kanban #5530: the chain source's), over maxPerOrigin
  const report = windowCounts();
  let reportTimer = null;
  const startReport = () => {
    if (reportTimer || !(reportMs > 0)) return;
    reportTimer = setInterval(() => {
      for (const r of report.take('requests', reportFrom)) {
        const sites = r.sites.length ? `; asked from ${r.sites.map(([x, n]) => `${x} (${n})`).join(', ')}` : '';
        log(`[fetch] ${r.key} in ${Math.round(reportMs / 1000)} s: ${r.n.requests} request(s), ${r.n.failed || 0} failed, ${r.n.aborted || 0} timed out or aborted${sites} (kanban #4064)`);
      }
    }, reportMs);
    if (reportTimer.unref) reportTimer.unref();
  };
  const unread = holdWatch();
  const lanes = new Map();   // lane -> { busy, waiting: [{ go, abort }] }
  // AND A WAITING CALL KEEPS ITS OWN DEADLINE: its signal aborts it in the queue too, not only once it is sent (a 5 s call waited
  // behind 30 s ones without bound)
  const take = async (lane, signal) => {
    let l = lanes.get(lane); if (!l) { l = { busy: 0, waiting: [] }; lanes.set(lane, l); }
    if (l.busy >= (laneMax.get(lane) ?? maxPerOrigin)) {
      await new Promise((go, no) => {
        const w = { go, abort: null };
        if (signal) {
          if (signal.aborted) { no(signal.reason || new Error('aborted')); return; }
          w.abort = () => { const i = l.waiting.indexOf(w); if (i >= 0) l.waiting.splice(i, 1); no(signal.reason || new Error('aborted')); };
          signal.addEventListener('abort', w.abort, { once: true });
        }
        l.waiting.push(w);
      });
    }
    l.busy++;
    // kanban #4603: an idle lane is let go (no request in flight, none waiting) - a stranger's /reach-probe names a fresh host and path
    // each time, and one lane row per address ever asked was kept for good; the next call to that lane makes a fresh row
    return () => { l.busy--; const next = l.waiting.shift(); if (next) next.go(); else if (l.busy <= 0 && !l.waiting.length && lanes.get(lane) === l) lanes.delete(lane); };
  };
  // A HOST THAT DOES NOT RESOLVE IS NOT DIALED AGAIN UNTIL A TIMEOUT HAS PASSED (kanban #742, measured 2026-10-28 on test host seat 3:
  // 112,473 TLSSocket objects alive an hour after its start, 111,216 of them destroyed, all to eight *.trycloudflare.com quick tunnels
  // of stopped installer test nodes still in the census - ~3.6 dials a second to each, every one failing at DNS and leaving its socket
  // behind; the heap reached the 1,024 MB limit about hourly and the 137 DNS lookups a second were nearly all misses). After ENOTFOUND
  // the host is answered at once with that failure, without a socket, for the same `timeoutMs` a request is allowed; then dialed again.
  const unresolved = new Map();   // hostname -> { untilMs, code } of its last ENOTFOUND; one entry per host that failed, none kept once it resolves
  // kanban #4603: kept for at most UNRESOLVED_KEPT_MOST hosts - a stranger's /reach-probe names a fresh unresolvable host each time and
  // its row was only dropped if that same host was asked again; expired rows go first, then the oldest (it is just dialed again)
  const remember = (host, code) => {
    unresolved.delete(host);
    if (unresolved.size >= UNRESOLVED_KEPT_MOST) {
      const now = Date.now();
      for (const [h, x] of unresolved) if (now >= x.untilMs) unresolved.delete(h);
      for (const h of unresolved.keys()) { if (unresolved.size < UNRESOLVED_KEPT_MOST) break; unresolved.delete(h); }
    }
    unresolved.set(host, { untilMs: Date.now() + timeoutMs, code });
  };
  const notFound = (e) => { for (let c = e, i = 0; c && i < 4; c = c.cause, i++) if (c.code === 'ENOTFOUND') return c.code; return null; };
  const f = async (input, init = {}) => {
    const called = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const url = routed(called, routes);
    init = noRedirect(init);   // kanban #3107, #3108
    let lane; try { lane = laneOf(called); } catch { return inner(input, init); }
    let host; try { host = new URL(url).hostname; } catch { host = null; }
    const gone = host && unresolved.get(host);
    if (gone) {
      if (Date.now() < gone.untilMs) throw new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ${gone.code} ${host} (not dialed again until the timeout has passed)`), { code: gone.code, hostname: host }) });
      unresolved.delete(host);
    }
    const opts = init && init.signal ? init : { ...init, signal: AbortSignal.timeout(timeoutMs) };
    startReport(); report.add(lane, 'requests'); report.site(lane);   // kanban #4064
    const done = await take(lane, opts.signal);
    try {
      const d = dispatcher && !opts.dispatcher ? await dispatcher() : null;
      for (let i = 0, wait; i < 2 && (wait = unread()); i++) await wait;   // kanban #6041: twice, as a second hold can fall into the first wait
      return await inner(typeof input === 'string' || input instanceof URL ? url : new Request(url, input), d ? { ...opts, dispatcher: d } : opts);
    } catch (e) {
      report.add(lane, opts.signal && opts.signal.aborted ? 'aborted' : 'failed');   // kanban #4064
      const code = host && notFound(e);
      if (code) remember(host, code);
      throw e;
    } finally { done(); }
  };
  f.unresolved = () => Object.fromEntries([...unresolved].map(([h, x]) => [h, { untilMs: x.untilMs, code: x.code }]));
  // kanban #5530: the lane of `url` (as called) gets its own cap `n`; a cap that is not a positive whole number is refused
  f.capLane = (url, n) => {
    if (!(Number.isInteger(n) && n > 0)) throw new Error(`a lane cap is a positive whole number, not ${n}`);
    const lane = laneOf(url); laneMax.set(lane, n); return lane;
  };
  f.inFlight = () => Object.fromEntries([...lanes].map(([o, l]) => [o, { busy: l.busy, waiting: l.waiting.length }]));
  return f;
}

// A CONNECTION TO A PEER IS KEPT FOR ITS NEXT REQUEST (kanban #1122, measured 2026-11-04 on an installer node on the main test
// host: GET /identity went unanswered for 5-15 s at a time, 29 connections in its listen queue; 33 of 39 s on the loop busy, half of it
// in TLS - 9.4 s reading, 3.1 s getPeerCertificate, 2.3 s handshakes and teardowns - over ~90 new TLS connections a minute to the
// seats behind one Tailscale serve host). Node's fetch closes an idle connection after 4 s when the server names no keep-alive time,
// and the seating agent's batch reads come every few seconds to a dozen seats at once, so nearly every read paid a new handshake.
// Kept `keepAliveMs` here instead; a server that names its own keep-alive time (Node's http server says 5 s) is still taken at its
// word, up to 10 min. The Agent is the class of Node's own fetch dispatcher (no undici package is shipped), made on the first request.
export function keepAliveDispatcher(native, keepAliveMs) {
  if (!(keepAliveMs > 0)) return null;
  let made = null;
  return () => made || (made = (async () => {
    // kanban #3539: the Agent itself, wherever this Node's undici keeps it (Node 26 keeps only a wrapper under '.1')
    if (!nativeGlobalAgent()) { try { await native('data:,'); } catch { /* no dispatcher: Node's own then */ } }
    const g = nativeGlobalAgent();
    try { return g && typeof g.constructor === 'function' ? new g.constructor({ keepAliveTimeout: keepAliveMs, keepAliveMaxTimeout: Math.max(keepAliveMs, 600000), connect: dialConnect() /* kanban #3133 */ }) : null; }
    catch { return null; }
  })());
}

/** ARENA_CHAIN_MAX_IN_FLIGHT, or CHAIN_MAX_IN_FLIGHT when it is unset or not a positive whole number (kanban #5530). */
export function chainLaneCap(env = process.env) {
  const n = Number(env.ARENA_CHAIN_MAX_IN_FLIGHT);
  return Number.isInteger(n) && n > 0 ? n : CHAIN_MAX_IN_FLIGHT;
}

/** Installs the routed, capped fetch as the process's own (main.js), from the environment. */
export function installFetchRoutes(env = process.env) {
  const routes = parseRoutes(env.ARENA_ROUTE_MAP);
  const maxPerOrigin = Number(env.ARENA_FETCH_MAX_PER_ORIGIN || 8);
  const timeoutMs = Number(env.ARENA_FETCH_TIMEOUT_MS || 30000);
  const keepAliveMs = Number(env.ARENA_FETCH_KEEPALIVE_MS ?? 30000);
  const native = globalThis.fetch.bind(globalThis);
  const f = cappedFetch(native, { routes, maxPerOrigin, timeoutMs, dispatcher: keepAliveDispatcher(native, keepAliveMs) });
  // kanban #5530: each chain source of ARENA_BITCOIND_URL (comma-separated, chain-rpc.js chainSources) its own cap, not the peers'
  const chainMax = chainLaneCap(env);
  const chainLanes = [];
  for (const u of String(env.ARENA_BITCOIND_URL || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    try { chainLanes.push(f.capLane(u, chainMax)); } catch { /* not a URL: its calls fail as before */ }
  }
  globalThis.fetch = f;
  return { routes: routes.length, maxPerOrigin, timeoutMs, keepAliveMs, chainMax, chainLanes: chainLanes.length };
}
