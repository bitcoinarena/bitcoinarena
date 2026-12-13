// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GUARDIANS' P2P, THROUGH THE NODES (kanban #562, 2026-10-21 ~07:00Z: "Lieber Tunneln damit wir nicht immer neue
// ads brauchen"). Fedimint's guardians run their consensus over a P2P link of their own - TLS over TCP to each peer's P2P
// URL - and every guardian of a node set up by hand or by the installer named `fedimint://127.0.0.1:<port>`: measured
// 2026-10-21, federation B's config (node-1.db.guardian/local.json) lists its seven peers at 127.0.0.1:8221..8281. That
// works only while every guardian runs on one machine. A peer's P2P URL is written into the federation's config at the key
// ceremony and never changes, while a node's address does (a quick tunnel's name changes on every restart). So:
//
//   THE URL    each guardian names `fedimint://127.0.0.1:<p2pTunnelPort(node key, slot)>` - a port every node derives the
//              same from the census, fixed for as long as the node key is;
//   OUTBOUND   every node listens on 127.0.0.1 at that port for each other guardian-capable node of the census, and carries
//              each connection to that node's CURRENT census endpoint, `<endpoint>/guardian-p2p` (or /guardian-next-p2p),
//              as a websocket - an address change needs only an advertisement update, never a new federation;
//   INBOUND    the seat takes /guardian-p2p and carries it to its own guardian's local P2P port (carryP2p below).
//
// Nothing is trusted on the way: fedimint's P2P is mutually TLS-authenticated with the keys of the ceremony, so a tunnel
// that reached the wrong node would only fail the handshake. Several nodes on one machine (the test host tests) share the
// listeners - a port another seat there already serves is left to it.
import { peerWsAgent } from './dial-guard.js';   // kanban #3934
import { createServer, connect as netConnect } from 'node:net';
import { createHash } from 'node:crypto';
import { WebSocket, createWebSocketStream } from 'ws';
import { messageBudget } from './body-budget.js';

/** The range the tunnel's ports are drawn from: below the ephemeral range, clear of the live guardian ports (32221-35281). */
export const P2P_TUNNEL_BASE = 20000, P2P_TUNNEL_SPAN = 10000;
/** The seat's path for each guardian slot's P2P. */
export const P2P_TUNNEL_PATHS = Object.freeze({ guardian: '/guardian-p2p', next: '/guardian-next-p2p' });

// A TUNNEL THAT IS NEVER IDLE (kanban #495, measured 2026-10-21 16:18-16:34Z on the 10-node founding 082e74b3: the guardians' P2P
// connections to the installer nodes, behind Cloudflare quick tunnels, closed every ~2 min 05 s - "peer closed connection without
// sending TLS close_notify" - a proxy's idle cut of a websocket that carried nothing for 100 s, then the reconnect; the cuts came at the
// DKG's start (16:19:08-16:19:23) and every guardian stayed at "Exchanging raw bytes" from 16:19:24): each end pings its websocket
// every P2P_KEEPALIVE_MS, so the proxy always sees traffic.
export const P2P_KEEPALIVE_MS = 30000;
function keepAlive(ws, everyMs = P2P_KEEPALIVE_MS) {
  const t = setInterval(() => { if (ws.readyState === 1) { try { ws.ping(); } catch { /* closing */ } } }, everyMs);
  if (t.unref) t.unref();
  ws.on('close', () => clearInterval(t));
  return () => clearInterval(t);
}

const hexOf = (k) => (typeof k === 'string' ? k : Buffer.from(k).toString('hex')).toLowerCase();

/** The local port a guardian's P2P URL names: the same on every node, from its node key and slot. */
export function p2pTunnelPort(nodeKey, slot = 'guardian') {
  if (!P2P_TUNNEL_PATHS[slot]) throw new Error(`p2p tunnel: no slot ${slot}`);
  const h = createHash('sha256').update(`BLWP/p2p-tunnel/${slot}/${hexOf(nodeKey)}`).digest();
  return P2P_TUNNEL_BASE + (h.readUInt32BE(0) % P2P_TUNNEL_SPAN);
}

/** INBOUND: a websocket the seat accepted on /guardian-p2p, carried byte for byte to the guardian's local P2P port. */
export function carryP2p(ws, port, { host = '127.0.0.1', connect = netConnect, keepAliveMs = P2P_KEEPALIVE_MS } = {}) {
  const stop = keepAlive(ws, keepAliveMs);
  const stream = createWebSocketStream(ws);
  const up = connect({ host, port });
  stream.pipe(up); up.pipe(stream);
  const done = () => { stop(); try { up.destroy(); } catch { /* gone */ } try { stream.destroy(); } catch { /* gone */ } };
  up.on('error', done); stream.on('error', done); up.on('close', done); stream.on('close', done);
  return { close: done };
}

// THE GUARDIANS' API, THROUGH THE NODES TOO (kanban #577, measured 2026-10-26 on federation e2f42eea): a federation's config names
// each guardian's API at the address its node had at the key ceremony - for the installer nodes a quick tunnel, gone at the next
// restart. A guardian that falls one session behind catches up by asking its peers' API for the signed session, so once the
// tunnels had changed six of ten guardians sat in session 736 for good ("Failed to fetch consensus version from peer" for every
// peer), and the federation halted with two peg-outs unsigned. So the seat hands its guardian FM_WS_API_CONNECT_OVERRIDES that
// send each peer's config address to the seat itself, `<seat>/guardian-api/<the peer's name>`, and the seat carries the
// websocket to that peer's CURRENT census endpoint `<endpoint>/guardian` - the same address the P2P tunnel follows. The
// overrides never change; only where the seat carries them does.
export const GUARDIAN_API_RELAY_PATH = '/guardian-api/';
export const GUARDIAN_NEXT_PATH = '/guardian-next';

/**
 * The overrides a guardian is started with: each peer's API URL in the federation's config (`apiEndpoints`, the client config's
 * `api_endpoints`: { peerId: { url, name } }) -> the seat's relay for that peer's name; its own -> its local API port. `seatRoot`
 * the seat's own ws://host:port. Kept: the entries of `existing` for an address not named here. Answers the variable's value.
 */
export function guardianApiOverrides({ apiEndpoints, ownName = null, seatRoot, ownApiPort = null, existing = '' }) {
  const out = new Map();
  for (const p of Object.values(apiEndpoints || {})) {
    if (!p || typeof p.url !== 'string' || typeof p.name !== 'string' || !/^[0-9a-f]{8,64}$/i.test(p.name)) continue;
    // A SEAT HOLDS TWO FEDERATIONS' GUARDIANS (kanban #1032, measured 2026-11-02 15:50Z: federation 4dc88be7 stood from 12:00Z, its guardians asked their peers for a finished
    // session through this relay and reached each node's first federation, session 9243 against 25533, and waited for ever): a peer named at .../guardian-next is carried there
    const next = /\/guardian-next\/?$/.test(p.url) ? GUARDIAN_NEXT_PATH : '';
    const to = ownName && p.name.toLowerCase() === String(ownName).toLowerCase() && ownApiPort ? `ws://127.0.0.1:${ownApiPort}/`
      : `${seatRoot}${GUARDIAN_API_RELAY_PATH}${p.name.toLowerCase()}${next}`;
    const url = p.url.replace(/(?<!\/)\/+$/, '');
    for (const v of [url, `${url}/`]) out.set(v, to);
  }
  for (const pair of String(existing || '').split(',')) {
    const i = pair.indexOf('=');
    if (i > 0 && !out.has(pair.slice(0, i).replace(/(?<!\/)\/+$/, '')) && !out.has(pair.slice(0, i))) out.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return [...out].map(([from, to]) => `${from}=${to}`).join(',');
}

/** The relay: a websocket the seat accepted on /guardian-api/<name>, its messages carried both ways to `<root>/guardian`. */
// BOUNDED WHILE THE GUARDIAN IS DIALLED, AND EITHER WAY ONCE IT IS OPEN (kanban #3062, audit gossip r4-3-1; a gap in #2075): measured, a
// census node whose endpoint takes TCP and never answers the upgrade left `up` CONNECTING for good (ws has no handshake timeout), and a
// stranger's whole messages went into `held` without limit - 48 MiB on one connection, still open after 1.5 s; #2075's budget counts only
// unfinished messages. Now: the dial has a deadline (RELAY_OPEN_MS), `held` at most RELAY_HELD_BYTES, and a side whose peer does not read
// (bufferedAmount past RELAY_BUFFERED_BYTES) ends the relay - a guardian's API message is far below each.
// AND ACROSS ALL RELAYS, BY COUNT, AND BY BACKPRESSURE ONCE OPEN (kanban #3143, #3155, #3162, refute r1120b-3 of #3062): measured, RELAY_HELD_BYTES
// held per relay only - 16 relays to a tarpit endpoint pinned 112 MiB together; an empty message counted 0, so 1,006,000 of them queued on one
// relay; and an open relay to a census node that read nothing took up to RELAY_BUFFERED_BYTES = 64 MiB per connection (4 relays, 160 MiB).
// Now every held message is charged RELAY_HELD_OVERHEAD on top of its bytes, a relay holds at most RELAY_HELD_MESSAGES of them and
// RELAY_HELD_BYTES, ALL relays together at most RELAY_HELD_TOTAL (the relay whose message would pass it is closed); and once open a side
// whose peer does not read is PAUSED at RELAY_HIGH_WATER (its socket stops being read, so the sender's bytes wait in its own buffers, not in
// the seat), resumed when the queue has gone out; RELAY_BUFFERED_BYTES stays the hard ceiling that ends the relay.
// AND WHAT THE CENSUS NODE SENDS, AND A RESERVE FOR EVERYONE ELSE (kanban #3188, #3189, #3190, refute r1120b-3-s2 of #3062): measured, the bounds
// counted only what a STRANGER sent. The dialled socket took one message of up to 64 MiB, watched by no budget and with no time limit: a census
// node that sent a 60 MiB frame's header and 40 MiB of it held 40 MiB per relay (3 relays, 120 MiB, all open); RELAY_BUFFERED_BYTES was
// checked before a send, so one 48 MiB answer to a client that does not read sat unsent in each relay (144 MiB over 3); and two stranger
// relays to a dead census node filled RELAY_HELD_TOTAL for 15 s at a time, so every honest client's first request to any other guardian that
// was not open within a moment closed that relay (0 of 3 answered). Now the dial takes messages of at most RELAY_UP_MESSAGE_MOST, its
// unfinished bytes count against UP_MESSAGES (body-budget.js messageBudget: RELAY_UP_BUDGET over all relays, one census node at most half,
// a message unfinished for RELAY_OPEN_MS not waited for); a send that would take a side past RELAY_BUFFERED_BYTES ends the relay before it
// is queued; and a relay that holds little (RELAY_HELD_SMALL) while the shared budget is full is held from RELAY_HELD_RESERVE, where one
// census node takes at most a quarter and one address at most half - a dead node's relays cannot shut the others out.
export const RELAY_OPEN_MS = 15000;
export const RELAY_HELD_BYTES = 4 * 1024 * 1024;
export const RELAY_HELD_TOTAL = 8 * 1024 * 1024;
export const RELAY_HELD_MESSAGES = 1024;
export const RELAY_HELD_OVERHEAD = 64;
export const RELAY_HELD_RESERVE = 1024 * 1024;
export const RELAY_HELD_SMALL = 64 * 1024;
export const RELAY_HIGH_WATER = 1024 * 1024;
export const RELAY_BUFFERED_BYTES = 16 * 1024 * 1024;
export const RELAY_UP_MESSAGE_MOST = Number(process.env.ARENA_RELAY_UP_MESSAGE_MOST) > 0 ? Number(process.env.ARENA_RELAY_UP_MESSAGE_MOST) : 8 * 1024 * 1024;
export const RELAY_UP_BUDGET = Math.max(2 * RELAY_UP_MESSAGE_MOST, Number(process.env.ARENA_RELAY_UP_BUDGET) > 0 ? Number(process.env.ARENA_RELAY_UP_BUDGET) : 16 * 1024 * 1024);
/** The budget all relays' held messages share (kanban #3143): `held` bytes charged now; `spare` of `reserve` for relays that hold little (#3190). */
export const relayHeldBudget = (total = RELAY_HELD_TOTAL, reserve = RELAY_HELD_RESERVE) => ({ total, held: 0, reserve, spare: 0, spareBy: new Map() });
const SHARED_HELD = relayHeldBudget();
/** The unfinished messages of every relay's dialled socket (kanban #3188): one census node (its root) at most half. */
export const relayUpBudget = (total = RELAY_UP_BUDGET) => messageBudget({ total, perAddress: Math.floor(total / 2), reserve: Math.max(1024 * 1024, Math.floor(total / 8)), messageMs: RELAY_OPEN_MS });
const UP_MESSAGES = relayUpBudget();
const relayDial = (url) => new WebSocket(url, { maxPayload: RELAY_UP_MESSAGE_MOST, handshakeTimeout: RELAY_OPEN_MS, agent: peerWsAgent(url) });   // kanban #3934
const addTo = (m, k, n) => { const v = (m.get(k) || 0) + n; if (v > 0) m.set(k, v); else m.delete(k); };
// RELAYS OPEN AT MOST HALF A HOST'S DIAL RATE (kanban #4225, audit #4138): every relay dials its census endpoint through the seat's one peer dialer,
// whose ceiling per host:port (#4064: 8 a second, a burst of 32) the seat's own pulls share - a stranger's ~100 /guardian-api upgrades a second
// spent it, and the seat's lock-set views, PRESENTs and receipt pulls to every seat behind a shared host were refused (EARENA_DIAL_LIMITED). A
// relay is closed before it dials ("try again later", 1013) past RELAY_ADDRESS_OPENS a second from one address (a burst of 8: a page's
// client opens one per guardian) or past RELAY_HOST_OPENS a second to one host (a burst of 24 of the dialer's 32): the seat keeps 2 a second
// and a burst of 8 of every host for its own dials
export const RELAY_ADDRESS_OPENS = { perSecond: 2, burst: 8 }, RELAY_HOST_OPENS = { perSecond: 6, burst: 24 };
const bucketsOf = ({ perSecond, burst }, now) => {
  const m = new Map();
  const can = (k) => { const t = now(), b = m.get(k) || { tokens: burst, at: t }; b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * perSecond); b.at = t;
    m.delete(k); m.set(k, b); while (m.size > 4096) m.delete(m.keys().next().value); return b; };
  return can;
};
export const relayOpenLimiter = ({ address: perAddress = RELAY_ADDRESS_OPENS, host: perHost = RELAY_HOST_OPENS, now = () => Date.now() } = {}) => {
  const byAddress = bucketsOf(perAddress, now), byHost = bucketsOf(perHost, now);
  return (root, address = '') => {
    let host; try { host = new URL(String(root)).host; } catch { host = String(root); }
    const a = byAddress(String(address || '').replace(/^::ffff:/, '')), h = byHost(host);
    if (a.tokens < 1 || h.tokens < 1) return false;
    a.tokens -= 1; h.tokens -= 1;
    return true;
  };
};
const RELAY_OPENS = relayOpenLimiter();
export function carryApi(ws, root, { openWs = relayDial, keepAliveMs = P2P_KEEPALIVE_MS, path = '/guardian',
  openMs = RELAY_OPEN_MS, heldBytes = RELAY_HELD_BYTES, heldMessages = RELAY_HELD_MESSAGES, budget = SHARED_HELD, highWater = RELAY_HIGH_WATER,
  bufferedBytes = RELAY_BUFFERED_BYTES, upMessages = UP_MESSAGES, address = ws && ws._socket ? ws._socket.remoteAddress : '', opens = RELAY_OPENS } = {}) {
  if (typeof opens === 'function' && !opens(root, address)) {   // kanban #4225
    try { ws.close(1013, 'too many relays to that host: try again later'); } catch { /* gone */ }
    return { close: () => { try { ws.terminate(); } catch { /* gone */ } } };
  }
  const up = openWs(`${root}${path}`);
  let held = [];
  let heldSize = 0, inMain = 0, inSpare = 0;
  let ended = false;
  if (!budget.spareBy) budget.spareBy = new Map();
  const who = `a:${String(address || '').replace(/^::ffff:/, '')}`, node = `n:${root}`;
  const release = () => {
    budget.held -= inMain; budget.spare = (budget.spare || 0) - inSpare; addTo(budget.spareBy, who, -inSpare); addTo(budget.spareBy, node, -inSpare);
    inMain = 0; inSpare = 0; heldSize = 0; held = [];
  };
  const stopDown = keepAlive(ws, keepAliveMs);
  let opening = setTimeout(() => done(), openMs);
  if (opening.unref) opening.unref();
  const done = () => {
    if (opening) { clearTimeout(opening); opening = null; }
    if (!ended) { ended = true; release(); }
    // an OPEN dialled socket is ended outright (kanban #3188): closing it would keep parsing an unfinished message until the close frame
    stopDown(); try { if (up.readyState === 1 && typeof up.terminate === 'function') up.terminate(); else up.close(); } catch { /* gone */ } try { ws.close(); } catch { /* gone */ }
  };
  const sizeOf = (m) => (m && typeof m.length === 'number' ? m.length : Array.isArray(m) ? m.reduce((n, b) => n + b.length, 0) : 0);
  // BACKPRESSURE: `from`'s socket is not read while `to` holds more than highWater unsent; the send that empties it resumes it
  const paused = new Set();
  const carry = (from, to, m, binary) => {
    if ((to.bufferedAmount || 0) + sizeOf(m) > bufferedBytes) { done(); return; }   // kanban #3189: with this message, not before it
    to.send(m, { binary }, () => {
      if (paused.has(from) && (to.bufferedAmount || 0) <= highWater / 2) { paused.delete(from); try { from.resume(); } catch { /* gone */ } }
    });
    if (!paused.has(from) && (to.bufferedAmount || 0) > highWater && typeof from.pause === 'function') { paused.add(from); try { from.pause(); } catch { /* gone */ } }
  };
  ws.on('message', (m, binary) => {
    if (ended) return;
    if (up.readyState === 1) { carry(ws, up, m, binary); return; }
    const n = sizeOf(m) + RELAY_HELD_OVERHEAD;
    if (held.length >= heldMessages || heldSize + n > heldBytes) { done(); return; }
    const reserve = budget.reserve || 0;
    if (budget.held + n <= budget.total) { budget.held += n; inMain += n; }
    else if (heldSize + n <= RELAY_HELD_SMALL && (budget.spare || 0) + n <= reserve && (budget.spareBy.get(who) || 0) + n <= Math.floor(reserve / 2)
      && (budget.spareBy.get(node) || 0) + n <= Math.floor(reserve / 4)) {
      budget.spare = (budget.spare || 0) + n; inSpare += n; addTo(budget.spareBy, who, n); addTo(budget.spareBy, node, n);   // kanban #3190
    } else { done(); return; }
    heldSize += n;
    held.push([m, binary]);
  });
  up.on('open', () => {
    if (opening) { clearTimeout(opening); opening = null; }
    if (ended) return;
    // kanban #3188: the census node's unfinished messages are budgeted too - while `up` parses them (a refused frame closes it, and ws drops the rest)
    if (upMessages && up._socket) upMessages.watch(up, up._socket, root, { live: () => up.readyState === 1 });
    keepAlive(up, keepAliveMs);
    const out = held; release();
    for (const [m, binary] of out) carry(ws, up, m, binary);
  });
  up.on('message', (m, binary) => { if (ended || ws.readyState !== 1) return; carry(up, ws, m, binary); });
  up.on('close', done); up.on('error', done); ws.on('close', done); ws.on('error', done);
  return { close: done };
}

/** A census endpoint as the root its websocket paths hang off: ws(s), no trailing slash. */
// A MACHINE THAT CANNOT REACH THE FUNNEL HOST (kanban #808: the second machine gets no socket from seat.example.com, so its guardian never caught up with its peers):
// ARENA_TUNNEL_HOST_MAP "from=to,from=to" sends a peer's tunnels over the host's other public name
const TUNNEL_HOSTS = String(process.env.ARENA_TUNNEL_HOST_MAP || '').split(',').map((x) => x.split('=')).filter((x) => x.length === 2 && x[0] && x[1]);
export const tunnelRoot = (endpoint) => TUNNEL_HOSTS.reduce((u, [from, to]) => u.split(`//${from}`).join(`//${to}`),
  String(endpoint || '').trim().replace(/^http(s?):/i, 'ws$1:').replace(/(?<!\/)\/+$/, ''));

/**
 * OUTBOUND: the listeners for every other guardian-capable node of the census. `ownKey` this node's key; `sync(entries)`
 * once in a while with the newest census entries - it opens a listener for a node that came in, points an open one at
 * a node's new endpoint, and closes one whose node left. `state()` what each port serves.
 */
export function createP2pTunnels({ ownKey, host = '127.0.0.1', say = () => {}, openWs = (url) => new WebSocket(url, { maxPayload: 64 * 1024 * 1024, handshakeTimeout: RELAY_OPEN_MS, agent: peerWsAgent(url) }),   // kanban #3934
     // kanban #3062: a dial has a deadline
  listen = createServer, keepAliveMs = P2P_KEEPALIVE_MS }) {
  const own = hexOf(ownKey);
  const ports = new Map();   // port -> { key, slot, root, server, state: 'listening' | 'shared' | 'opening', connections }
  function open(port, row) {
    const server = listen((sock) => {
      const target = ports.get(port);
      if (!target || !target.root) { sock.destroy(); return; }
      // AN ERROR BEFORE THE TUNNEL IS OPEN (kanban #677, measured 2026-10-26 on inst577-2: "read ECONNRESET ... Unhandled 'error' event"
      // ended the node): fedimintd may reset its connection while the websocket to a slow or dead tunnel is still opening, and a socket
      // with no error listener throws - it is listened to from the start, and its websocket closed with it
      sock.on('error', () => { try { ws.terminate(); } catch { /* not open */ } });
      const ws = openWs(`${target.root}${P2P_TUNNEL_PATHS[target.slot]}`);
      sock.pause();
      ws.on('open', () => {
        keepAlive(ws, keepAliveMs);
        const stream = createWebSocketStream(ws);
        stream.pipe(sock); sock.pipe(stream); sock.resume();
        const done = () => { try { sock.destroy(); } catch { /* gone */ } try { stream.destroy(); } catch { /* gone */ } };
        stream.on('error', done); sock.on('error', done); stream.on('close', done); sock.on('close', done);
      });
      ws.on('error', (e) => { say(`[p2p-tunnel] ${port} -> ${target.root}: ${e.message}`); sock.destroy(); });
      target.connections++;
    });
    row.server = server; row.state = 'opening';
    server.on('error', (e) => {
      // A PORT ANOTHER SEAT ON THIS MACHINE SERVES is left to it, and asked again at the next sync
      row.state = e.code === 'EADDRINUSE' ? 'shared' : 'failed'; row.why = e.message; row.server = null;
    });
    server.listen(port, host, () => { row.state = 'listening'; say(`[p2p-tunnel] ${port} carries ${row.slot} ${row.key.slice(0, 8)} to ${row.root}`); });
  }
  // `prefer(keyHex)`: true for a node a federation record this seat holds names as a guardian (kanban #1226), or one a founding in progress seats (#1358)
  function sync(entries, { prefer = null } = {}) {
    const want = new Map();
    const preferred = (k) => { try { return typeof prefer === 'function' && !!prefer(k); } catch { return false; } };
    for (const e of entries || []) {
      const a = e && e.advert;
      if (!(a && a.guardianCapable === true && a.endpoint)) continue;
      const key = hexOf(e.pubkey);
      if (key === own) continue;
      for (const slot of Object.keys(P2P_TUNNEL_PATHS)) {
        const port = p2pTunnelPort(key, slot);
        // A GUARDIAN KEEPS ITS PORT (kanban #1226, audit 2 #1204 INSTALLER-DOORS-7): ports are a hash of the node key mod 10,000 and the last
        // census entry on a port won - a key ground to another guardian's port, bonded, cut that guardian off from its federation's peers on
        // every seat. A node a held federation record names as a guardian keeps the port against one no record names.
        const had = want.get(port);
        // AND THE OLDER BOND KEEPS IT (kanban #1358, audit 4 fixesA-7): during a founding no record names its guardians yet, so a later bonded key
        // ground onto a founding guardian's port took it and the DKG hung at "Exchanging raw bytes". A guardian the founding seats is preferred
        // too; between two keys equally preferred the lower bond height keeps the port, never the entry listed last.
        const height = Number.isInteger(e.height) ? e.height : Number.MAX_SAFE_INTEGER;
        if (had && had.key !== key) {
          say(`[p2p-tunnel] ${port}: ${had.key.slice(0, 8)} and ${key.slice(0, 8)} map to one port`);
          const pa = preferred(had.key), pb = preferred(key);
          if (pa && !pb) continue;
          if (pa === pb && (had.height < height || (had.height === height && had.key < key))) continue;
        }
        want.set(port, { key, slot, root: tunnelRoot(a.endpoint), height });
      }
    }
    for (const [port, row] of ports) {
      const w = want.get(port);
      if (!w) { if (row.server) row.server.close(); ports.delete(port); continue; }
      if (row.root !== w.root) { say(`[p2p-tunnel] ${port}: ${row.key.slice(0, 8)} moved to ${w.root}`); row.root = w.root; }
      if (!row.server && row.state !== 'opening') open(port, row);
    }
    for (const [port, w] of want) if (!ports.has(port)) { const row = { ...w, server: null, state: 'new', connections: 0 }; ports.set(port, row); open(port, row); }
  }
  function close() { for (const row of ports.values()) if (row.server) row.server.close(); ports.clear(); }
  const state = () => [...ports].map(([port, r]) => ({ port, node: r.key, slot: r.slot, root: r.root, state: r.state, connections: r.connections }));
  /** The current endpoint root of the census node whose key begins with `name` (a guardian's name in the federation config), or null. */
  const rootOf = (name) => {
    const n = String(name || '').toLowerCase();
    if (!/^[0-9a-f]{8,64}$/.test(n)) return null;
    for (const r of ports.values()) if (r.slot === 'guardian' && r.key.startsWith(n) && r.root) return r.root;
    return null;
  };
  return { sync, close, state, rootOf };
}
