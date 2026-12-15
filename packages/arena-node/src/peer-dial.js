// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PEER THIS NODE CANNOT DIAL DIRECTLY IS DIALED THROUGH ANOTHER EGRESS (kanban #3934, the owner 2026-11-28: "Mach einen automatischen
// fallback dass jede node das kann"). Found by #3932: from our home network no TCP reached two Tailscale Funnel relays in Japan
// (203.0.113.153/.217) - port 443 and 80 timed out while ping answered and six other countries reached the node behind them in 2-4 s - so
// none of our 14 seats could dial that node and it was never seated. Through Cloudflare WARP or Tor it answered at once.
//
// Every connection this process opens to another node goes through one dialer: Node's own fetch and WebSocket (the process's undici
// dispatcher, dial-guard.js) and the `ws` package's dials (peerWsAgent: relay, p2p tunnel, nostr relays). It dials
//   1. DIRECT, as before (the connect-time dial guard's lookup, #3133);
//   2. on a failure AT CONNECT - refused, reset, unreachable, no answer in DIRECT_CONNECT_MS, a TLS handshake cut off - and only then (an HTTP
//      error answer is an answer; a name that does not resolve or resolves to a private address, a bad certificate are not retried), through
//      the relay nodes of point 3 first (the default, nothing installed), then - when the operator set one up - a local SOCKS5 proxy: a Cloudflare WARP proxy (WARP refuses host names: the host is resolved here and dialed by IP, TLS stays end to
//      end with SNI = the host) or Tor (dialed by host name, Tor resolves it);
//   3. NOTHING INSTALLED (the owner 2026-11-28, on the card: "must work automatically on every operator node"): through 1-2 random census
//      nodes of OTHER operators as relays (egress-relay.js: GET /egress-relay?host=&port= upgraded to a websocket, carried as raw TCP to that
//      host:port - only to a census node's own public endpoint, never a loopback or private one). TLS runs end to end inside it, SNI and
//      certificate the target's: the relay sees bytes it cannot read, and every answer a seat takes is signed by the target anyway. HTTPS only;
//   4. the path that worked is remembered per host and port for FALLBACK_REMEMBER_MS (30 min): its next dials go that way at once; every
//      DIRECT_RETRY_MS a direct connect is tried beside it (TCP and TLS only, no request) and, answered, the host goes direct again.
// NO TRAFFIC STORM (#3912-#3915): fallback dials are capped - FALLBACK_PER_MINUTE in all, FALLBACK_HOST_PER_MINUTE per host, FALLBACK_IN_FLIGHT
// at once - and a host that failed through every fallback too is not tried through one again for FALLBACK_HOLD_MS. Over a cap the dial fails
// with its direct error, as without a fallback. Only public hosts fall back: an IP literal on a private or loopback address, a local name, the
// operator's own route targets never do.
//
// WHICH WAYS (arena.conf fallback_proxies -> ARENA_FALLBACK_PROXIES), a comma list; the order of the tries is always: direct, relay nodes,
// local proxies (the owner 2026-11-28: "the path through other nodes is the DEFAULT fallback"):
//   (unset: relay,auto - the owner 2026-11-28: a local WARP/Tor "only if the operator set one up ... off unless present/configured")
//   relay                other census nodes carry the call (step 3); on unless `norelay` or `off` is named
//   norelay              no relay nodes
//   auto                 a local WARP proxy (`warp-cli settings`: "WarpProxy on port N"; else 127.0.0.1:40000) and Tor SOCKS ports
//                        (the installer's own 19050 + port offset, 9050, 9150) - each one that answers a SOCKS5 greeting; looked again every
//                        DETECT_EVERY_MS
//   off                  no fallback: every dial direct, as before #3934
//   warp://host:port     a WARP proxy (by IP)         tor://host:port   Tor (by name)
//   socks5://host:port   any SOCKS5 proxy, by name    socks5ip://host:port   any SOCKS5 proxy, by IP
// "auto" may stand beside named ones (auto,tor://127.0.0.1:9150). Nothing shared changes: what a seat signs, serves or agrees on is the same;
// only how its own connection reaches the peer.
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup, Resolver } from 'node:dns';
import { execFile } from 'node:child_process';
import { WebSocket, createWebSocketStream } from 'ws';
import { internalAddress } from './public-fetch.js';
import { localHostName } from '../../arena-client/src/node-discovery.js';

export const FALLBACK_REMEMBER_MS = 30 * 60000;
export const DIRECT_RETRY_MS = 5 * 60000;
export const DIRECT_CONNECT_MS = 10000;
export const FALLBACK_CONNECT_MS = 20000;
export const FALLBACK_PER_MINUTE = 120;
export const FALLBACK_HOST_PER_MINUTE = 30;
export const FALLBACK_IN_FLIGHT = 32;
export const FALLBACK_HOLD_MS = 60000;
export const DETECT_EVERY_MS = 10 * 60000;
const HOSTS_KEPT_MOST = 4096;

// NO CONNECTION STORM TO ONE HOST EITHER (kanban #4064, measured 2026-12-02 on a home seat of release 2026.1.9.30: ~4.5 min after its start the
// seat opened 330-410 new TCP connections a second, all to the one host 21 census seats sit behind, until it was stopped; the home router keeps
// each one 120 s in its connection table, the table (16,384) filled and every device behind it lost the internet). Every direct dial to a public host now
//   - waits its turn: at most HOST_OPENS_PER_SECOND new connections a second to one host:port (a burst of HOST_BURST_SECONDS times that), a dial waiting longer
//     than HOST_OPEN_WAIT_MS - or finding HOST_WAITING_MOST dials already waiting - fails without a socket (EARENA_DIAL_LIMITED);
//   - is not made while its host cools down: after COOL_AFTER failures at connect in a row the host is not dialed directly for COOL_FIRST_MS,
//     doubling up to COOL_MOST_MS while the failures go on (EARENA_DIAL_COOLING; a fallback path, capped as before, may still carry it);
//   - gives each resolved address DIRECT_ATTEMPT_MS before the next one is tried (Node's own 250 ms gave up on a slow handshake and dialed the
//     next address: three SYNs for one connection to a host with three IPv4 addresses).
// And every DIAL_REPORT_MS a host that took DIAL_REPORT_FROM dials or more in that time is logged with its counts and the call sites that asked.
export const DIRECT_ATTEMPT_MS = 2000;
export const HOST_OPENS_PER_SECOND = 8;
// THE BURST COVERS A COLD LOCK-SET WINDOW (review of #4064, measured on a 21-seat stand-in for the funnel host: with a burst of 16, a lock-set
// window that found no idle connection - 21 seats behind the one name, each pulled at once - had 18-20 of 21 answered inside its 3 s, against
// 20-21 without the ceiling). 4 s of the rate (32) opens a whole window's connections at once; what fills a router's table is the rate held for
// minutes (an entry stays 120 s), and that stays 8 a second.
export const HOST_BURST_SECONDS = 4;
export const HOST_OPEN_WAIT_MS = 10000;
export const HOST_WAITING_MOST = 64;
export const COOL_AFTER = 3;
export const COOL_FIRST_MS = 2000;
export const COOL_MOST_MS = 60000;
export const DIAL_REPORT_MS = 60000;
export const DIAL_REPORT_FROM = 120;

const OWN_FRAMES = /peer-dial\.js|fetch-routes\.js|dial-guard\.js|node:internal|node:_http|node:net|node:tls|node_modules[\\/]ws[\\/]|\(node:|^\s*at new Promise|<anonymous>/;
/** The first two stack frames outside the dialing code (`file:line < file:line`), for the reports: which code asked for the connection
 *  (two, as most peer reads go through a helper such as peer-read.js, and the frame under it names the loop). */
export function callerOf(stack = new Error().stack) {
  const out = [];
  for (const l of String(stack || '').split('\n').slice(1)) {
    if (OWN_FRAMES.test(l)) continue;
    const m = /([^\s/\\()]+\.m?js):(\d+):\d+\)?\s*$/.exec(l);
    if (m) { out.push(`${m[1]}:${m[2]}`); if (out.length === 2) break; }
  }
  return out.length ? out.join(' < ') : 'unknown';
}

/** Counts per key over a window, with the call sites sampled (`every`th call) - one per host or lane (kanban #4064). */
export function windowCounts({ every = 16 } = {}) {
  const rows = new Map();
  const rowOf = (k) => { let r = rows.get(k); if (!r) { r = { n: {}, sites: new Map(), seen: 0 }; rows.set(k, r); if (rows.size > HOSTS_KEPT_MOST) rows.delete(rows.keys().next().value); } return r; };
  return {
    add(k, what, n = 1) { const r = rowOf(k); r.n[what] = (r.n[what] || 0) + n; },
    site(k, stack) { const r = rowOf(k); if (r.seen++ % every !== 0) return; const s = callerOf(stack === undefined ? new Error().stack : stack); r.sites.set(s, (r.sites.get(s) || 0) + 1); },
    /** The rows whose `what` count reached `from`, and the window started anew. */
    take(what, from) {
      const out = [];
      for (const [k, r] of rows) if ((r.n[what] || 0) >= from) out.push({ key: k, n: { ...r.n }, sites: [...r.sites].sort((a, b) => b[1] - a[1]).slice(0, 4) });
      rows.clear();
      return out.sort((a, b) => (b.n[what] || 0) - (a.n[what] || 0));
    },
  };
}
const sitesText = (sites) => sites.length ? `; asked from ${sites.map(([s, n]) => `${s} (${n})`).join(', ')}` : '';

// a failure at connect, before a byte of the request went out: the only kind retried through a fallback
const CONNECT_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'EPIPE', 'ECONNABORTED',
  'EADDRNOTAVAIL', 'EARENA_CONNECT_TIMEOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
export function connectFailure(e) {
  for (let c = e, i = 0; c && i < 4; c = c.cause, i++) {
    if (c.code === 'ENOTFOUND' || c.code === 'EAI_AGAIN' || c.code === 'EARENA_INTERNAL_ADDRESS' || /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT/.test(String(c.code || ''))) return false;
    if (CONNECT_CODES.has(c.code)) return true;
    if (Array.isArray(c.errors) && c.errors.some((x) => connectFailure(x))) return true;   // autoSelectFamily's AggregateError
  }
  return false;
}

const strip = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** May this host be dialed through a fallback at all? A public name or a public IP literal, not one the operator routes himself. */
export function fallbackEligible(host, { operator = new Set() } = {}) {
  const h = strip(host);
  if (!h || operator.has(h)) return false;
  if (net.isIP(h)) return !internalAddress(h);
  return !localHostName(h) && !h.endsWith('.onion');
}

/** arena.conf fallback_proxies read: { auto, off, list: [{ id, kind, host, port, byName }] }. */
export function parseFallbackProxies(text) {
  const words = String(text === undefined || text === null || text === '' ? 'relay,auto' : text).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const out = { relay: true, auto: false, off: false, list: [], errors: [] };
  for (const w of words) {
    if (w === 'relay') continue;
    if (w === 'norelay') { out.relay = false; continue; }
    if (w === 'auto') { out.auto = true; continue; }
    if (w === 'off' || w === 'none' || w === '0') { out.off = true; continue; }
    const m = /^(warp|tor|socks5|socks5h|socks5ip):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{1,5})\/?$/.exec(w);
    if (!m || Number(m[3]) < 1 || Number(m[3]) > 65535) { out.errors.push(`${w}: not warp://, tor://, socks5:// or socks5ip://host:port`); continue; }
    const kind = m[1] === 'socks5h' ? 'socks5' : m[1];
    out.list.push({ id: `${kind}://${m[2]}:${m[3]}`, kind, host: strip(m[2]), port: Number(m[3]), byName: kind === 'tor' || kind === 'socks5' });
  }
  if (out.off) { out.auto = false; out.relay = false; out.list = []; }
  return out;
}

/** Does a SOCKS5 proxy answer at host:port (a greeting offering no authentication, answered 05 00)? */
export function socksAnswers(host, port, { timeoutMs = 1500 } = {}) {
  return new Promise((ok) => {
    const s = net.connect({ host, port });
    const end = (v) => { clearTimeout(t); s.destroy(); ok(v); };
    const t = setTimeout(() => end(false), timeoutMs);
    s.once('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.once('data', (d) => end(d.length >= 2 && d[0] === 5 && d[1] === 0));
    s.once('error', () => end(false));
    s.once('close', () => end(false));
  });
}

/** WARP's proxy port as `warp-cli settings` names it ("Mode: WarpProxy on port 40123"), or null. */
export function warpProxyPort({ run = (cmd, args) => new Promise((ok) => execFile(cmd, args, { timeout: 3000 }, (e, out) => ok(e ? '' : String(out || '')))) } = {}) {
  return run('warp-cli', ['--accept-tos', 'settings']).then((out) => { const m = /WarpProxy on port (\d{1,5})/i.exec(out || ''); return m ? Number(m[1]) : null; }, () => null);
}

/** The local fallback proxies that answer: WARP first, then Tor. */
export async function detectProxies({ env = process.env, answers = socksAnswers, warpPort = warpProxyPort } = {}) {
  const off = Number(env.ARENA_PORT_OFFSET || 0) || 0;
  const cand = [];
  const w = await warpPort().catch(() => null);
  for (const p of [w, 40000]) if (p && !cand.some((c) => c.port === p)) cand.push({ kind: 'warp', host: '127.0.0.1', port: p, byName: false });
  for (const p of [19050 + off, 9050, 9150]) if (!cand.some((c) => c.port === p)) cand.push({ kind: 'tor', host: '127.0.0.1', port: p, byName: true });
  const up = await Promise.all(cand.map((c) => answers(c.host, c.port).catch(() => false)));
  return cand.filter((_, i) => up[i]).map((c) => ({ ...c, id: `${c.kind}://${c.host}:${c.port}` }));
}

function timeoutError(what, ms) { return Object.assign(new Error(`${what}: no connection within ${ms} ms`), { code: 'EARENA_CONNECT_TIMEOUT' }); }

// one socket, connected (and for TLS, secured) within `ms`, or its error
function settle(sock, event, ms, what) {
  return new Promise((ok, no) => {
    const t = setTimeout(() => { sock.destroy(); no(timeoutError(what, ms)); }, ms);
    const fail = (e) => { clearTimeout(t); sock.destroy(); no(e); };
    sock.once('error', fail);
    sock.once(event, () => { clearTimeout(t); sock.removeListener('error', fail); ok(sock); });
  });
}

// read exactly n bytes from a raw socket during the SOCKS exchange
function readBytes(sock, n, state) {
  return new Promise((ok, no) => {
    const tryTake = () => {
      if (state.buf.length >= n) { const out = state.buf.subarray(0, n); state.buf = state.buf.subarray(n); cleanup(); ok(out); return true; }
      return false;
    };
    const onData = (d) => { state.buf = Buffer.concat([state.buf, d]); tryTake(); };
    const onEnd = () => { cleanup(); no(Object.assign(new Error('the proxy closed the connection'), { code: 'ECONNRESET' })); };
    const onErr = (e) => { cleanup(); no(e); };
    const cleanup = () => { sock.removeListener('data', onData); sock.removeListener('end', onEnd); sock.removeListener('close', onEnd); sock.removeListener('error', onErr); };
    if (tryTake()) return;
    sock.on('data', onData); sock.once('end', onEnd); sock.once('close', onEnd); sock.once('error', onErr);
  });
}

const SOCKS_REPLY = { 1: 'general failure', 2: 'not allowed by the proxy', 3: 'network unreachable', 4: 'host unreachable', 5: 'connection refused', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported' };

/** A raw TCP socket to dest:port through a SOCKS5 proxy (no authentication), the CONNECT answered. `dest` a name or an IP. */
export async function socksConnect(proxy, dest, port, { timeoutMs = FALLBACK_CONNECT_MS } = {}) {
  const sock = net.connect({ host: proxy.host, port: proxy.port });
  const t = setTimeout(() => sock.destroy(timeoutError(`${proxy.id} to ${dest}:${port}`, timeoutMs)), timeoutMs);
  try {
    await new Promise((ok, no) => { sock.once('connect', ok); sock.once('error', no); });
    const st = { buf: Buffer.alloc(0) };
    sock.write(Buffer.from([5, 1, 0]));
    const g = await readBytes(sock, 2, st);
    if (g[0] !== 5 || g[1] !== 0) throw Object.assign(new Error(`${proxy.id} wants authentication`), { code: 'EARENA_SOCKS' });
    let addr;
    const v = net.isIP(dest);
    if (v === 4) addr = Buffer.from([1, ...dest.split('.').map(Number)]);
    else if (v === 6) addr = Buffer.concat([Buffer.from([4]), ipv6Bytes(dest)]);
    else { const n = Buffer.from(dest, 'utf8'); if (n.length > 255) throw new Error('host name too long'); addr = Buffer.concat([Buffer.from([3, n.length]), n]); }
    sock.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, Buffer.from([port >> 8, port & 255])]));
    const h = await readBytes(sock, 4, st);
    if (h[0] !== 5) throw Object.assign(new Error(`${proxy.id}: not a SOCKS5 answer`), { code: 'EARENA_SOCKS' });
    if (h[1] !== 0) throw Object.assign(new Error(`${proxy.id} to ${dest}:${port}: ${SOCKS_REPLY[h[1]] || `reply ${h[1]}`}`), { code: h[1] === 5 ? 'ECONNREFUSED' : h[1] === 4 || h[1] === 3 ? 'EHOSTUNREACH' : 'EARENA_SOCKS', socksReply: h[1] });
    const rest = h[3] === 1 ? 4 : h[3] === 4 ? 16 : h[3] === 3 ? (await readBytes(sock, 1, st))[0] : 0;
    await readBytes(sock, rest + 2, st);
    if (st.buf.length) sock.unshift(st.buf);
    clearTimeout(t);
    return sock;
  } catch (e) { clearTimeout(t); sock.destroy(); throw e; }
}
function ipv6Bytes(a) {
  const [l, r] = a.split('::'); const L = l ? l.split(':') : [], R = r !== undefined && r ? r.split(':') : [];
  const words = r === undefined ? L : [...L, ...Array(8 - L.length - R.length).fill('0'), ...R];
  return Buffer.from(words.flatMap((w) => { const n = parseInt(w || '0', 16); return [n >> 8, n & 255]; }));
}

// ONE WHOLE ANSWER (kanban #4672, audit wf20 d0-seat-gossip-1): a relay sees the TLS record boundaries. One that let the FIRST record of an
// answer through (status line, headers, 16 KiB of body) and dropped the rest got its path remembered by #4371's "first bytes" rule, renewed on
// every later dial and tried first - every answer longer than one record never reached the seat while an honest relay was there. A path is
// now remembered only once one whole HTTP/1.x answer came back over it: its head, then content-length bytes, the chunks up to the last one,
// a 101/204/304 at its head, or (no length given) the peer's end. answerWatch() -> (chunk | null at the end) -> true once one is whole.
export function answerWatch() {
  let buf = Buffer.alloc(0), st = 'head', left = 0;
  return (chunk) => {
    if (chunk === null) return st === 'close';
    if (st === 'close' || st === 'bad') return false;
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      if (st === 'head') {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) { if (buf.length > 65536) { st = 'bad'; buf = Buffer.alloc(0); } return false; }
        const head = buf.subarray(0, i).toString('latin1'); buf = buf.subarray(i + 4);
        const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
        if (!m) { st = 'bad'; buf = Buffer.alloc(0); return false; }
        const code = Number(m[1]);
        if (code === 101 || code === 204 || code === 304) return true;
        if (code < 200) continue;   // 100 Continue and the like: the answer follows
        if (/\r\ntransfer-encoding:[^\r]*chunked/i.test(head)) { st = 'size'; continue; }
        const cl = /\r\ncontent-length:[ \t]*(\d{1,15})[ \t]*(?:\r|$)/i.exec(head);
        if (cl) { left = Number(cl[1]); st = 'len'; continue; }
        st = 'close'; buf = Buffer.alloc(0); return false;   // until the peer ends it
      }
      if (st === 'len') { if (buf.length >= left) return true; left -= buf.length; buf = Buffer.alloc(0); return false; }
      if (st === 'data') { if (buf.length < left) { left -= buf.length; buf = Buffer.alloc(0); return false; } buf = buf.subarray(left); st = 'size'; continue; }
      // 'size' or 'trailer': one line
      const i = buf.indexOf('\r\n');
      if (i < 0) { if (buf.length > 4096) { st = 'bad'; buf = Buffer.alloc(0); } return false; }
      const line = buf.subarray(0, i).toString('latin1'); buf = buf.subarray(i + 2);
      if (st === 'trailer') { if (!line) return true; continue; }
      const m = /^([0-9a-fA-F]{1,12})/.exec(line);
      if (!m) { st = 'bad'; buf = Buffer.alloc(0); return false; }
      const n = parseInt(m[1], 16);
      if (n === 0) st = 'trailer'; else { left = n + 2; st = 'data'; }
    }
  };
}

/**
 * The dialer. `lookup` the direct dials' (dial-guard.js guardedLookup); `proxies` the fallback_proxies text; `detect` finds local ones.
 * dial({ host, port, tls, servername, alpn, tlsOptions }) -> a connected socket (TLS secured when `tls`). connect is undici's connector.
 */
export function createPeerDialer({ proxies = process.env.ARENA_FALLBACK_PROXIES, env = process.env, lookup = dnsLookup, operator = () => new Set(), nowMs = () => Date.now(),
  detect = (o) => detectProxies(o), publicResolve = null, relays: relaysGiven = () => [], openRelay = null, relayMs = FALLBACK_CONNECT_MS, directMs = DIRECT_CONNECT_MS, fallbackMs = FALLBACK_CONNECT_MS, log = (l) => console.log(l), limits = {} } = {}) {
  const conf = parseFallbackProxies(proxies);
  let relays = relaysGiven;
  const envNum = (k, d) => { const n = Number(env && env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
  const L = { perMinute: FALLBACK_PER_MINUTE, hostPerMinute: FALLBACK_HOST_PER_MINUTE, inFlight: FALLBACK_IN_FLIGHT, holdMs: FALLBACK_HOLD_MS, rememberMs: FALLBACK_REMEMBER_MS, directRetryMs: DIRECT_RETRY_MS,
    // kanban #4064: the operator may move the ceiling and the attempt time (ARENA_DIAL_HOST_PER_SECOND, ARENA_DIAL_ATTEMPT_MS)
    hostPerSecond: envNum('ARENA_DIAL_HOST_PER_SECOND', HOST_OPENS_PER_SECOND), burstSeconds: HOST_BURST_SECONDS, openWaitMs: HOST_OPEN_WAIT_MS, waitingMost: HOST_WAITING_MOST,
    attemptMs: Math.max(10, envNum('ARENA_DIAL_ATTEMPT_MS', DIRECT_ATTEMPT_MS)), coolAfter: COOL_AFTER, coolFirstMs: COOL_FIRST_MS, coolMostMs: COOL_MOST_MS,
    reportMs: DIAL_REPORT_MS, reportFrom: DIAL_REPORT_FROM, ...limits };
  const sessions = new Map();
  const via = new Map();     // host:port -> { proxy, sinceMs, untilMs, nextDirectMs, directError, dials }
  const held = new Map();    // host:port -> untilMs: every fallback failed too
  const directSeen = new Map();   // host:port -> when a direct re-try last connected (a fallback dial finishing after it is not remembered)
  const cut = new Map();     // `host:port path-id` -> untilMs: an answer over that path began and never ended (kanban #4672) - tried last
  let recent = []; const hostRecent = new Map(); let inFlight = 0;
  const counts = { direct: 0, fallback: 0, fallbackFailed: 0, limited: 0, backDirect: 0, directFailed: 0, hostLimited: 0, cooling: 0 };
  let found = null, foundAt = -Infinity, finding = null;

  // ONE GATE PER HOST:PORT (kanban #4064): a token bucket for new direct connections, the dials waiting for a token, and the cool-down
  const gates = new Map();   // key -> { tokens, atMs, waiting: [{ ok, no, t }], timer, fails, coolMs, coolUntilMs, lastError }
  const gateOf = (key) => {
    let g = gates.get(key);
    if (!g) {
      g = { tokens: L.burstSeconds * L.hostPerSecond, atMs: nowMs(), waiting: [], timer: null, fails: 0, coolMs: 0, coolUntilMs: 0, lastError: '' };
      gates.set(key, g);
      if (gates.size > HOSTS_KEPT_MOST) for (const [k, x] of gates) if (k !== key && !x.waiting.length && !x.timer && nowMs() >= x.coolUntilMs) { gates.delete(k); if (gates.size <= HOSTS_KEPT_MOST) break; }
    }
    return g;
  };
  const refill = (g) => { const now = nowMs(); g.tokens = Math.min(L.burstSeconds * L.hostPerSecond, g.tokens + Math.max(0, now - g.atMs) * L.hostPerSecond / 1000); g.atMs = now; };
  const limitedError = (key, why) => Object.assign(new Error(`${key}: not dialed - ${why} (kanban #4064)`), { code: 'EARENA_DIAL_LIMITED' });
  function release(g) {
    if (g.timer || !g.waiting.length) return;
    refill(g);
    const t = setTimeout(() => {
      g.timer = null; refill(g);
      while (g.waiting.length && g.tokens >= 1) { g.tokens -= 1; const w = g.waiting.shift(); clearTimeout(w.t); w.ok(); }
      release(g);
    }, Math.max(1, Math.ceil((1 - g.tokens) * 1000 / L.hostPerSecond)));
    if (t.unref) t.unref();
    g.timer = t;
  }
  /** Resolves when this dial may open a connection to `key`; rejects (no socket made) when it waited too long or too many wait. */
  function turn(key) {
    const g = gateOf(key); refill(g);
    if (!g.waiting.length && g.tokens >= 1) { g.tokens -= 1; return null; }
    if (g.waiting.length >= L.waitingMost) { counts.hostLimited++; report.add(key, 'limited'); return Promise.reject(limitedError(key, `${g.waiting.length} dials already wait for it`)); }
    return new Promise((ok, no) => {
      const w = { ok, no, t: null };
      w.t = setTimeout(() => { const i = g.waiting.indexOf(w); if (i >= 0) g.waiting.splice(i, 1); counts.hostLimited++; report.add(key, 'limited');
        no(limitedError(key, `more than ${L.hostPerSecond} new connections a second asked of it for ${L.openWaitMs} ms`)); }, L.openWaitMs);
      if (w.t.unref) w.t.unref();
      g.waiting.push(w); release(g);
    });
  }
  const cooled = (g) => nowMs() < g.coolUntilMs;
  function directFailed(key, e) {
    const g = gateOf(key);
    g.fails++; g.lastError = String((e && (e.code || e.message)) || '');
    // ONE STEP PER COOL-DOWN (review of #4064): the dials already in flight when a cool-down began fail one after another; each of them doubled
    // it, so one blip of the host under a burst of dials put it - and every seat behind it - out of reach for the full 60 s at once. A failure
    // while the host cools down counts, it does not lengthen the cool-down; the next one after it passed doubles it.
    if (g.fails >= L.coolAfter && nowMs() >= g.coolUntilMs) {
      g.coolMs = g.coolMs ? Math.min(L.coolMostMs, g.coolMs * 2) : L.coolFirstMs;
      g.coolUntilMs = nowMs() + g.coolMs;
    }
  }
  function directOk(key) { const g = gates.get(key); if (g) { g.fails = 0; g.coolMs = 0; g.coolUntilMs = 0; } }

  // THE REPORT (kanban #4064): a host that took DIAL_REPORT_FROM dials or more in a window is logged with what came of them and who asked
  const report = windowCounts();
  let reportTimer = null;
  const startReport = () => {
    if (reportTimer || !(L.reportMs > 0)) return;
    reportTimer = setInterval(() => {
      for (const r of report.take('dials', L.reportFrom)) {
        const n = r.n; const fails = Object.entries(n).filter(([k]) => k.startsWith('fail:')).map(([k, v]) => `${k.slice(5)} ${v}`).join(', ');
        log(`[peer-dial] ${r.key} in ${Math.round(L.reportMs / 1000)} s: ${n.dials} dial(s), ${n.connected || 0} connected, ${n.failed || 0} failed${fails ? ` (${fails})` : ''}, `
          + `${n.limited || 0} past the ceiling of ${L.hostPerSecond}/s, ${n.cooling || 0} in a cool-down${sitesText(r.sites)} (kanban #4064)`);
      }
    }, L.reportMs);
    if (reportTimer.unref) reportTimer.unref();
  };

  const resolver = publicResolve || ((h) => new Promise((ok) => { try { const r = new Resolver({ timeout: 3000, tries: 1 }); r.setServers(['1.1.1.1', '8.8.8.8']); r.resolve4(h, (e, a) => ok(e ? [] : a)); } catch { ok([]); } }));

  async function proxyList() {
    if (conf.off) return [];
    if (!conf.auto) return conf.list;
    const now = nowMs();
    if (!found || now - foundAt > DETECT_EVERY_MS) {
      if (!finding) finding = Promise.resolve(detect({ env })).catch(() => []).then((x) => { found = x || []; foundAt = nowMs(); finding = null;
        if (found.length) log(`[peer-dial] fallback egress: ${found.map((p) => p.id).join(', ')} (kanban #3934)`); return found; });
      await finding;
    }
    const all = [...conf.list];
    for (const p of found || []) if (!all.some((q) => q.id === p.id)) all.push(p);
    return all;
  }

  // The egress relay's direct-only carry cannot inherit this seat's operator or tailnet
  // exceptions. Check the exact answers handed to connect, including every family it may try.
  function relayLookup(host, options, callback) {
    lookup(host, options, (err, answer, family) => {
      if (err) return callback(err);
      const addresses = Array.isArray(answer) ? answer : [{ address: answer }];
      if (addresses.some(({ address }) => internalAddress(address))) {
        return callback(Object.assign(new Error('private relay destination'), { code: 'EARENA_INTERNAL_ADDRESS' }));
      }
      callback(null, answer, family);
    });
  }

  function directSocket(t, ms = directMs) {
    const host = strip(t.host);
    const autoSelectFamilyAttemptTimeout = L.attemptMs;   // kanban #4064: one connection, one attempt per address that answers within it
    if (!t.tls) return settle(net.connect({ host, port: t.port, lookup: t.noFallback ? relayLookup : lookup, autoSelectFamilyAttemptTimeout }), 'connect', ms, `${host}:${t.port}`);
    const servername = t.servername || (net.isIP(host) ? undefined : host);
    const s = tls.connect({ ...(t.tlsOptions || {}), host, port: t.port, servername, lookup: t.noFallback ? relayLookup : lookup, autoSelectFamilyAttemptTimeout, ALPNProtocols: t.alpn, session: servername ? sessions.get(servername) : undefined });
    if (servername) s.on('session', (x) => { sessions.set(servername, x); if (sessions.size > 256) sessions.delete(sessions.keys().next().value); });
    return settle(s, 'secureConnect', ms, `${host}:${t.port}`);
  }

  // WARP takes IPs only: the host's address as the system resolves it (the dial guard's lookup); a tailnet or private answer (MagicDNS) is
  // asked again of a public resolver, and a private address is never dialed through a proxy
  async function destFor(proxy, host) {
    if (proxy.byName || net.isIP(host)) return host;
    const sys = await new Promise((ok) => lookup(host, { family: 0, all: true }, (e, a) => ok(e ? [] : (Array.isArray(a) ? a : [{ address: a }]))));
    const pub = sys.map((x) => x.address).filter((a) => !internalAddress(a));
    const pick = pub.find((a) => net.isIP(a) === 4) || pub[0];
    if (pick) return pick;
    const more = (await resolver(host)).filter((a) => !internalAddress(a));
    if (more.length) return more[0];
    throw Object.assign(new Error(`${host} has no public address to dial through ${proxy.id}`), { code: 'EARENA_NO_PUBLIC_ADDRESS' });
  }

  async function proxySocket(proxy, t) {
    const host = strip(t.host);
    const dest = await destFor(proxy, host);
    const raw = await socksConnect(proxy, dest, t.port, { timeoutMs: fallbackMs });
    if (!t.tls) return raw;
    const servername = t.servername || (net.isIP(host) ? undefined : host);
    return settle(tls.connect({ ...(t.tlsOptions || {}), socket: raw, servername, ALPNProtocols: t.alpn }), 'secureConnect', fallbackMs, `${host}:${t.port} through ${proxy.id}`);
  }

  // THROUGH A RELAY NODE (egress-relay.js): the websocket to the relay dialed without relays (no relay of a relay), TLS to the target inside
  let relayProof = null;   // kanban #4172: (host, port, relayUrl) -> the x-arena-relay-proof header, set by the node (setRelayProof); kanban #4868: it names the relay
  const relayOpen = openRelay || ((relayUrl, host, port) => new Promise((ok, no) => {
    const u = `${String(relayUrl).replace(/(?<!\/)\/+$/, '').replace(/^http/i, 'ws')}${RELAY_PATH}?host=${encodeURIComponent(host)}&port=${port}`;
    // kanban #4172 (ruling #4443): this node's proof of its census key, so the relay carries it ahead of unproven askers
    let proof = null; try { proof = relayProof ? relayProof(host, port, relayUrl) : null; } catch { proof = null; }
    const ws = new WebSocket(u, { agent: dialerAgent(api, /^wss:/i.test(u), { noRelay: true }), handshakeTimeout: relayMs, maxPayload: 1048576, perMessageDeflate: false,
      ...(typeof proof === 'string' ? { headers: { 'x-arena-relay-proof': proof } } : {}) });
    ws.once('open', () => ok(createWebSocketStream(ws)));
    ws.once('error', (e) => no(Object.assign(e, { code: e.code || 'ECONNREFUSED' })));
    ws.once('unexpected-response', (q, r) => { ws.terminate(); no(Object.assign(new Error(`relay ${relayUrl} answered ${r.statusCode}`), { code: 'EARENA_RELAY_REFUSED' })); });
  }));
  async function relaySocket(relay, t) {
    const host = strip(t.host);
    const duplex = await relayOpen(relay.url, host, t.port);
    const s = tls.connect({ ...(t.tlsOptions || {}), socket: duplex, servername: t.servername || (net.isIP(host) ? undefined : host), ALPNProtocols: t.alpn });
    return settle(s, 'secureConnect', relayMs, `${host}:${t.port} through ${relay.id}`);
  }
  const relayPick = (t) => {
    if (!t.tls || t.noRelay) return [];
    let list = []; try { list = (relays(strip(t.host), t.port) || []).map(String).filter(Boolean); } catch { list = []; }
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    return list.slice(0, RELAYS_TRIED).map((url) => ({ id: `relay:${url.replace(/^\w+:\/\//, '').replace(/(?<!\/)\/+$/, '')}`, kind: 'relay', url, byName: true }));
  };

  function mayFallBack(key) {
    const now = nowMs();
    recent = recent.filter((x) => now - x < 60000);
    const hr = (hostRecent.get(key) || []).filter((x) => now - x < 60000);
    if (recent.length >= L.perMinute || hr.length >= L.hostPerMinute || inFlight >= L.inFlight) return false;
    recent.push(now); hr.push(now); hostRecent.set(key, hr);
    if (hostRecent.size > HOSTS_KEPT_MOST) for (const [k, v] of hostRecent) if (!v.some((x) => now - x < 60000)) hostRecent.delete(k);
    return true;
  }

  async function throughFallback(key, t, directError, first = null) {
    const now = nowMs();
    const h = held.get(key);
    if (h && now < h) throw directError;
    // the owner 2026-11-28: other census nodes FIRST (nothing to install), a local proxy the operator set up after them
    const list = [...(conf.relay ? relayPick(t) : []), ...(await proxyList())];
    if (first && first.kind === 'relay' && !list.some((p) => p.id === first.id)) list.push(first);
    if (!list.length) throw directError;
    let order = first ? [first, ...list.filter((p) => p.id !== first.id)] : list;
    // kanban #4672: a path that cut an answer short to this peer comes after every other (stable: the random relay pick stays as it was)
    const isCut = (p) => (cut.get(`${key} ${p.id}`) ?? -Infinity) > now;
    order = [...order.filter((p) => !isCut(p)), ...order.filter(isCut)];
    let last = null; const t0 = nowMs();
    for (const p of order) {
      if (!mayFallBack(key)) { counts.limited++; throw directError; }
      inFlight++;
      try {
        const s = p.kind === 'relay' ? await relaySocket(p, t) : await proxySocket(p, t);
        const had = via.get(key);
        if ((directSeen.get(key) ?? -Infinity) >= t0) { counts.fallback++; return s; }   // direct answered meanwhile: this one used, not remembered
        // REMEMBERED ONLY ONCE THE PEER ANSWERED THROUGH IT (kanban #4371, audit #4138 gossip a10-2): a relay that passed the TLS handshake and
        // dropped the request was remembered at secureConnect, tried first on every later dial and renewed each time - the peer stayed out of reach
        // although an honest relay was there. The path is kept (and renewed) when the first bytes of an answer come back over it; a path that
        // never answers is never remembered, and a remembered one that stops answering is not renewed (it lapses at its untilMs).
        const remember = () => {
          const was = via.get(key);
          via.set(key, { proxy: p, sinceMs: was && was.proxy.id === p.id ? was.sinceMs : nowMs(), untilMs: nowMs() + L.rememberMs, nextDirectMs: was ? was.nextDirectMs : nowMs() + L.directRetryMs,
            directError: String((directError && (directError.code || directError.message)) || ''), dials: ((was && was.dials) || 0) + 1 });
          if (via.size > HOSTS_KEPT_MOST) via.delete(via.keys().next().value);
        };
        // seen at the stream's own push, not by a 'data' listener (one would switch the socket to flowing and lose the caller's first bytes).
        // kanban #4672: kept and renewed once one WHOLE answer came back (answerWatch), not at its first bytes; an answer that began and was
        // never finished when the socket closed forgets the path (if it was the remembered one) and puts it after every other for this peer.
        if (typeof s.push === 'function' && typeof s.once === 'function') {
          const push = s.push; const whole = answerWatch(); let began = false, done = false;
          s.push = function (chunk, ...rest) {
            if (chunk === null || (chunk && chunk.length)) {
              if (chunk) began = true;
              let ok = false; try { ok = whole(chunk); } catch { ok = false; }
              if (ok) { done = true; s.push = push; remember(); cut.delete(`${key} ${p.id}`); }
            }
            return push.call(this, chunk, ...rest);
          };
          s.once('close', () => {
            if (done || !began) return;
            s.push = push;
            cut.set(`${key} ${p.id}`, nowMs() + L.rememberMs);
            if (cut.size > HOSTS_KEPT_MOST) cut.delete(cut.keys().next().value);
            const v = via.get(key); if (v && v.proxy.id === p.id) via.delete(key);
          });
        } else remember();
        if (!had || had.proxy.id !== p.id) log(`[peer-dial] ${key} not reached directly (${directError && (directError.code || directError.message)}): reached through ${p.id} (kanban #3934)`);
        counts.fallback++; held.delete(key);
        return s;
      } catch (e) { last = e; } finally { inFlight--; }
    }
    counts.fallbackFailed++;
    held.set(key, nowMs() + L.holdMs);
    if (held.size > HOSTS_KEPT_MOST) held.delete(held.keys().next().value);
    via.delete(key);
    throw Object.assign(directError, { fallbackError: last && (last.code || last.message) });
  }

  // the periodic direct re-try: a connect beside the remembered path, no request; answered -> the host goes direct again
  function retryDirect(key, t) {
    directSocket(t).then((s) => { s.destroy(); directSeen.set(key, nowMs()); if (directSeen.size > HOSTS_KEPT_MOST) directSeen.delete(directSeen.keys().next().value); if (via.delete(key)) { counts.backDirect++; log(`[peer-dial] ${key} reached directly again (kanban #3934)`); } }, () => { /* still not: kept on its fallback */ });
  }

  async function dial(t) {
    const host = strip(t.host); const port = Number(t.port);
    t = { ...t, host, port };
    const key = `${host}:${port}`;
    const publicHost = fallbackEligible(host, { operator: operator() });   // kanban #4064: the gate below is for public hosts only
    // kanban #4752: a dial with noFallback (the egress door's carry for an asker, server.js) goes direct only - no local WARP/Tor lent to a
    // stranger, no remembered path used or forgotten, and none of the fallback budget the seat's own dials to its peers need is spent
    const eligible = !conf.off && publicHost && !t.noFallback;
    if (t.noRelay && !t.noFallback) { const v0 = via.get(key); if (v0 && v0.proxy.kind === 'relay') via.delete(key); }
    const now = nowMs();
    const v = eligible ? via.get(key) : null;
    if (v && now < v.untilMs) {
      if (now >= v.nextDirectMs) { v.nextDirectMs = now + L.directRetryMs; retryDirect(key, t); }
      try { return await throughFallback(key, t, Object.assign(new Error(`${key}: remembered as not reached directly`), { code: 'ECONNREFUSED' }), v.proxy); }
      catch { /* the remembered path failed: direct, as for a new host */ }
    } else if (v) via.delete(key);
    // kanban #4064: a public host cooling down after failures at connect is not dialed directly; one asked too often waits its turn. The
    // seat's own services - a loopback or private address, a local name, the operator's route targets - leave no entry in a router's table
    // and are dialed as before.
    if (!publicHost) return directSocket(t).then((s) => { counts.direct++; return s; });
    startReport(); report.add(key, 'dials'); if (t.stack) report.site(key, t.stack);
    const g = gateOf(key);
    if (cooled(g)) {
      counts.cooling++; report.add(key, 'cooling');
      const e = Object.assign(new Error(`${key}: not dialed for ${Math.ceil((g.coolUntilMs - nowMs()) / 1000)} s more - ${g.fails} failure(s) at connect in a row, the last ${g.lastError} (kanban #4064)`),
        { code: 'EARENA_DIAL_COOLING' });
      if (!eligible) throw e;
      return throughFallback(key, t, e);
    }
    const wait = turn(key);
    if (wait) await wait;
    try { const s = await directSocket(t); counts.direct++; report.add(key, 'connected'); directOk(key); return s; }
    catch (e) {
      const atConnect = connectFailure(e);
      counts.directFailed++; report.add(key, 'failed'); report.add(key, `fail:${(e && e.code) || 'other'}`);
      if (atConnect) directFailed(key, e);
      if (!eligible || !atConnect) throw e;
      return throughFallback(key, t, e);
    }
  }

  /** undici's connector (Agent({ connect })): opts { hostname, protocol, port, servername, httpSocket }, callback(err, socket). */
  function connect(opts, callback) {
    const secure = opts.protocol === 'https:' || opts.protocol === 'wss:';
    const port = Number(opts.port) || (secure ? 443 : 80);
    const host = strip(opts.hostname || opts.host);
    if (opts.httpSocket) {   // a TLS connection over a socket undici already holds (a proxy's tunnel)
      settle(tls.connect({ socket: opts.httpSocket, servername: opts.servername || (net.isIP(host) ? undefined : host), ALPNProtocols: ['http/1.1'] }), 'secureConnect', directMs, host).then((s) => callback(null, s), callback);
      return;
    }
    dial({ host, port, tls: secure, servername: opts.servername || undefined, alpn: secure ? ['http/1.1'] : undefined })
      .then((s) => { s.setNoDelay(true); s.setKeepAlive(true, 60000); callback(null, s); }, (e) => callback(e, null));
  }

  /** Which way host:port is reached now: 'direct', or the fallback proxy's id. */
  function pathOf(host, port) {
    const v = via.get(`${strip(host)}:${Number(port)}`);
    return v && nowMs() < v.untilMs ? v.proxy.id : 'direct';
  }

  /** For the owner page (/owner/standing): the proxies, and every peer reached only through one. */
  function status() {
    const now = nowMs();
    return { enabled: !conf.off, relay: conf.relay, mode: conf.off ? 'off' : conf.auto ? 'auto' : conf.list.length ? 'named' : 'relay', proxies: [...conf.list, ...(found || []).filter((p) => !conf.list.some((q) => q.id === p.id))].map((p) => ({ id: p.id, kind: p.kind, byName: p.byName })),
      viaFallback: [...via].filter(([, v]) => now < v.untilMs).map(([k, v]) => ({ peer: k, via: v.proxy.id, kind: v.proxy.kind, sinceMs: v.sinceMs, untilMs: v.untilMs, directError: v.directError, dials: v.dials })),
      unreachable: [...held].filter(([, u]) => now < u).map(([k, u]) => ({ peer: k, untilMs: u })), counts: { ...counts },
      // kanban #4064: the ceiling per host, and every host cooling down or with dials waiting for their turn
      ceiling: { perSecond: L.hostPerSecond, attemptMs: L.attemptMs },
      throttled: [...gates].filter(([, g]) => g.waiting.length || now < g.coolUntilMs).map(([k, g]) => ({ peer: k, waiting: g.waiting.length, coolUntilMs: now < g.coolUntilMs ? g.coolUntilMs : null, fails: g.fails, lastError: g.lastError })) };
  }

  const api = { dial, connect, pathOf, status, proxyList, errors: conf.errors, setRelays: (fn) => { relays = typeof fn === 'function' ? fn : () => []; },
    setRelayProof: (fn) => { relayProof = typeof fn === 'function' ? fn : null; } };   // kanban #4172
  return api;
}
export const RELAY_PATH = '/egress-relay';
export const RELAYS_TRIED = 2;

/** An http(s).Agent whose connections the dialer makes - the `ws` package's dials (new WebSocket(url, { agent })). */
export function dialerAgent(dialer, secure, { noRelay = false } = {}) {
  const Base = secure ? https.Agent : http.Agent;
  class PeerAgent extends Base {
    createConnection(o, cb) {
      const tlsOptions = {};
      for (const k of ['rejectUnauthorized', 'ca', 'cert', 'key', 'checkServerIdentity']) if (o[k] !== undefined) tlsOptions[k] = o[k];
      // kanban #4064: the stack names the code that opened this websocket (new WebSocket runs to here in the same turn), for the dial report
      dialer.dial({ host: o.host || o.hostname, port: Number(o.port) || (secure ? 443 : 80), tls: secure, servername: o.servername || undefined, tlsOptions, noRelay, stack: new Error().stack })
        .then((s) => cb(null, s), (e) => cb(e));
      return undefined;
    }
  }
  return new PeerAgent({ keepAlive: false });
}
