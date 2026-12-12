// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TWO DOORS A HOSTER IS TESTED AT (kanban #3976, #3925 step 2, spec §25B.3, §25B.5, §25B.6):
//
// GET /hosting/ready?round=<id>&nonce=<n> - this node's signed word that it will serve the round's client now (arena-protocol hosting.js):
// round id, game id, client hash, the asker's nonce, its time. Only for a round it sits on and whose client it holds - the same check /play
// makes (hosted-client.js servingCheck), so a ready answer is never given where /play would refuse. The frontend asks it of rank 1 before it
// navigates; a prober times its first byte.
//
// GET /hosting/probe?seed=<32 bytes hex>&n=<bytes> - n bytes (1 to HOSTING_PROBE_BYTES) that only this seed names, so no cache, tunnel or
// relay can answer for the node: chunk j (PROBE_CHUNK bytes) is SHAKE256("ARENA/v1/HostingProbe" || seed || u64 BE j), the answer the chunks in
// order cut to n. A prober computes the same bytes and times the download (HOSTING_MIN_MBPS). Streamed as made, with backpressure: a slow
// reader holds one chunk, never 16 MiB.
//
// NOT A TRAFFIC PUMP (#3912-#3915): the probe sends up to 16 MiB for one GET, so it is held hard. FROM #3982 (ruling on kanban #3976 (2)) it
// answers only a caller that proves a census key: the ask names the prober's key and time and is signed by it (hosting-standing.js
// checkHostingProbeAsk; `isCensusKey` the newest chain census this node read), PROBE_PER_KEY_DAY asks per key and day (the daily test's slot and
// one retry; "Test now" asks three census peers and is counted on their keys), PROBE_ALL in all in PROBE_WINDOW_MS, and ONE at a time - two
// probes sharing the line halve each other and fail a node that would pass: a second caller gets 429 with retry-after and asks again inside
// its slot. A door built without `isCensusKey` (a test) keeps the by-address stopgap of #3976. /hosting/ready is cheap (one small file read
// and hashed) and held to READY_PER_ASKER a minute.
//
// GET /hosting/ready?game=<id>&nonce=<n> (#3982, step 2 of the daily test): the same signed answer for a game this node hosts and holds a client
// of, with no round - the round id signed as 32 zero bytes. GET /hosting/client?game=<id>: that client's bytes (step 4), signed as served under
// the asset kind (its hash is its name).
import { createHash } from 'node:crypto';
import { canonicalAddress, askerAddress } from './reach-check.js';
import { ipKey } from './faucet.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { signHostingReady, HOSTING_PROBE_BYTES, HOSTING_MIN_MBPS } from '../../arena-protocol/src/hosting.js';
import { checkHostingProbeAsk, hostingDayOf, HOSTING_DAY_MS, HOSTING_ASK_NOW } from '../../arena-protocol/src/hosting-standing.js';
import { SERVED_HEADER, SERVED_KIND, servedHeader } from '../../arena-protocol/src/served-sig.js';
import { servingCheck, ownOriginCheck, clientOf, SERVED_COMMON } from './hosted-client.js';

export const PROBE_TAG = 'ARENA/v1/HostingProbe';
export const PROBE_CHUNK = 64 * 1024;
export const PROBE_WINDOW_MS = 10 * 60000;
export const PROBE_PER_ASKER = 4;
export const PROBE_ALL = 12;
export const PROBE_AT_ONCE = 2;
/** From #3982: asks per prober key and day, and one probe at a time. */
export const PROBE_PER_KEY_DAY = 2;
export const PROBE_AT_ONCE_KEYED = 1;
// "TEST NOW" ASKS ARE COUNTED APART (kanban #4640): an ask signed as kind 'now' (GET /hosting/test, run for whoever names this node) takes
// PROBE_NOW_PER_KEY_DAY a key and day and PROBE_NOW_ALL in PROBE_WINDOW_MS of its own - never the drawn prober's daily test and its retry
export const PROBE_NOW_PER_KEY_DAY = 3;
export const PROBE_NOW_ALL = 6;
export const PROBE_RETRY_AFTER_S = 20;
export const READY_PER_ASKER = 60;
export const READY_ALL = 1200;
// ONE NETWORK CANNOT TAKE THE WHOLE BUDGET (kanban #4520, #4525): an asker is counted by its /64 (IPv6) or address (IPv4), and one wider
// network - an IPv6 /48 or an IPv4 /24 - takes at most this many of READY_ALL a minute
export const READY_PER_NET = 300;
// A FEW NETWORKS CANNOT SPEND THE WHOLE MINUTE (kanban #4682): READY_PER_NET alone lets four /48s take all of READY_ALL for a round this node
// really serves, so every seat's hoster-rank probe, the player's page and a drawn prober's step 2 got 429. Once READY_ALL is spent, a network
// that has asked at most READY_LIGHT this minute still draws from a reserve of READY_RESERVE asks no heavy network can touch: to shut the door
// a stranger needs READY_RESERVE / READY_LIGHT more networks, each asking little; the work stays bounded at READY_ALL + READY_RESERVE a minute
export const READY_LIGHT = 10;
export const READY_RESERVE = 1200;
const HEX32 = /^[0-9a-f]{64}$/;
const TAG = Buffer.from(PROBE_TAG, 'utf8');

/** Chunk `j` of the probe bytes for `seed` (32 bytes): PROBE_CHUNK bytes. */
export function probeChunk(seed, j) {
  const m = Buffer.alloc(TAG.length + 32 + 8);
  TAG.copy(m, 0); Buffer.from(seed).copy(m, TAG.length); m.writeBigUInt64BE(BigInt(j), TAG.length + 32);
  return createHash('shake256', { outputLength: PROBE_CHUNK }).update(m).digest();
}

/** The whole answer for (seed, n), for a prober's check and for tests. */
export function probeBytes(seed, n) {
  const out = Buffer.alloc(n);
  for (let j = 0, at = 0; at < n; j++, at += PROBE_CHUNK) probeChunk(seed, j).copy(out, at, 0, Math.min(PROBE_CHUNK, n - at));
  return out;
}

/** A sliding-window counter per asking address and in all: take(ip) -> null (taken) or why not. */
function limiter({ perAsker, all, windowMs, nowMs, perNet = Infinity, netOf = null, light = 0, reserve = 0 }) {
  const asks = new Map(), nets = new Map(); let every = [], spare = [];
  return (ip) => {
    const now = nowMs();
    const mine = (asks.get(ip) || []).filter((t) => now - t < windowMs);
    if (mine.length >= perAsker) return `at most ${perAsker} in ${Math.round(windowMs / 60000)} min from one address`;
    const net = netOf ? netOf(ip) : null;
    const ours = net === null ? null : (nets.get(net) || []).filter((t) => now - t < windowMs);
    if (ours && ours.length >= perNet) return `at most ${perNet} in ${Math.round(windowMs / 60000)} min from one network`;
    every = every.filter((t) => now - t < windowMs);
    let pool = every;
    if (every.length >= all) {
      // kanban #4682: the reserve, for a network (or, with no netOf, an asker) that has asked little this minute
      spare = spare.filter((t) => now - t < windowMs);
      if ((ours || mine).length >= light || spare.length >= reserve) return 'this node is busy with such asks: try later';
      pool = spare;
    }
    mine.push(now); asks.set(ip, mine); pool.push(now);
    if (ours) { ours.push(now); nets.set(net, ours); }
    if (asks.size > 10000) for (const [a, v] of asks) if (!v.some((t) => now - t < windowMs)) asks.delete(a);
    if (nets.size > 10000) for (const [a, v] of nets) if (!v.some((t) => now - t < windowMs)) nets.delete(a);
    return null;
  };
}

/** The asker as a limit counts it (kanban #4520/#4525): an IPv6 address by its /64, an IPv4 address as it is. */
const askerKey = (ip) => ipKey(ip) || String(ip || '');
/** Its wider network: an IPv6 /48 (of a /64 key), an IPv4 /24. */
const askerNet = (k) => {
  const v6 = /^([0-9a-f]{4}:[0-9a-f]{4}:[0-9a-f]{4}):[0-9a-f]{4}::\/64$/.exec(k);
  if (v6) return v6[1] + '::/48';
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(k);
  return v4 ? v4[1] + '.0/24' : k;
};

/**
 * The doors' logic for server.js. `roundOf(ridBytes)` the round contract this node holds (or null), `hosted` its hosted games, `committeeOf(rid,
 * role)` the roster's draw, `nodePubkey` / `sign(digest)` the node key, `ownAddress(req)` its public address (kanban #3977: a path cannot host). ready(req, params) -> { status, body }; probe(req, res, params) answers
 * itself (a stream) and resolves when done.
 */
export function createHostingDoors({ roundOf, hosted, committeeOf, nodePubkey, sign, ownAddress = (req) => `http://${String(req.headers.host || '')}`, nowMs = () => Date.now(), env = process.env,
  probeWindowMs = PROBE_WINDOW_MS, probePerAsker = PROBE_PER_ASKER, probeAll = PROBE_ALL, probeAtOnce = null, isCensusKey = null, verify = null, dayMs = HOSTING_DAY_MS,
  perKeyDay = PROBE_PER_KEY_DAY, nowPerKeyDay = PROBE_NOW_PER_KEY_DAY } = {}) {
  const keyed = typeof isCensusKey === 'function' && typeof verify === 'function';
  const atOnce = probeAtOnce ?? (keyed ? PROBE_AT_ONCE_KEYED : PROBE_AT_ONCE);
  const byKey = new Map();   // `${day}:${key}` -> asks taken (`${day}:now:${key}` for "Test now" asks, kanban #4640)
  const readyLimit = limiter({ perAsker: READY_PER_ASKER, all: READY_ALL, windowMs: 60000, nowMs, perNet: READY_PER_NET, netOf: askerNet,
    light: READY_LIGHT, reserve: READY_RESERVE });
  // ASKS FOR A ROUND THIS NODE DOES NOT SERVE (kanban #4520) are answered from a local lookup and counted apart: junk round ids never take
  // the budget of the asks this node hosts
  const junkLimit = limiter({ perAsker: READY_PER_ASKER, all: READY_ALL, windowMs: 60000, nowMs, perNet: READY_PER_NET, netOf: askerNet });
  const probeLimit = limiter({ perAsker: probePerAsker, all: probeAll, windowMs: probeWindowMs, nowMs });
  const keyedLimit = limiter({ perAsker: probeAll, all: probeAll, windowMs: probeWindowMs, nowMs });
  const nowLimit = limiter({ perAsker: PROBE_NOW_ALL, all: PROBE_NOW_ALL, windowMs: probeWindowMs, nowMs });
  let running = 0;
  const ipOf = (req) => askerKey(canonicalAddress(askerAddress(req, { env })));

  // A GAME THIS NODE HOSTS AND HOLDS A CLIENT OF (the daily test's steps 2 and 4): { ok, g, client } or { ok: false, status, why }
  const gameClient = (game) => {
    const g = hosted.get(String(game || '').toLowerCase());
    if (!g) return { ok: false, status: 404, why: 'this node does not host that game' };
    const client = clientOf(g);
    return client.ok ? { ok: true, g, client } : { ok: false, status: 404, why: client.why };
  };

  function ready(req, { round, nonce, game = null }) {
    const r = String(round || '').toLowerCase(), n = String(nonce || '').toLowerCase();
    if (game !== null && game !== undefined && !round) {
      const gh = String(game).toLowerCase();
      if (!HEX32.test(gh) || !HEX32.test(n)) return { status: 400, body: { ok: false, why: 'GET /hosting/ready?game=<64 hex>&nonce=<64 hex>' } };
      const gc = gameClient(gh);
      if (!gc.ok) { const no = junkLimit(ipOf(req)); return no ? { status: 429, body: { ok: false, why: no } } : { status: gc.status, body: { ok: false, why: gc.why } }; }
      const no = readyLimit(ipOf(req));
      if (no) return { status: 429, body: { ok: false, why: no } };
      const own = ownOriginCheck(ownAddress(req));
      if (!own.ok) return { status: own.status, body: { ok: false, why: own.why } };
      return { status: 200, body: signHostingReady({ node: nodePubkey, round: '00'.repeat(32), game: gh, client: gc.client.hash, nonce: n, time: Math.floor(nowMs() / 1000) }, sign) };
    }
    if (!HEX32.test(r) || !HEX32.test(n)) return { status: 400, body: { ok: false, why: 'GET /hosting/ready?round=<64 hex>&nonce=<64 hex>' } };
    const rid = fromHex(r);
    let contract = null; try { contract = roundOf(rid); } catch { contract = null; }
    const s = servingCheck({ contract, hosted, committeeOf: (role) => committeeOf(rid, role), nodePubkey });
    if (!s.ok) { const no = junkLimit(ipOf(req)); return no ? { status: 429, body: { ok: false, why: no } } : { status: s.status, body: { ok: false, why: s.why } }; }
    const no = readyLimit(ipOf(req));
    if (no) return { status: 429, body: { ok: false, why: no } };
    // ONE NODE, ONE ORIGIN (kanban #3977, §25B.2): never ready where /play would refuse for the address
    const own = ownOriginCheck(ownAddress(req));
    if (!own.ok) return { status: own.status, body: { ok: false, why: own.why } };
    const a = signHostingReady({ node: nodePubkey, round: r, game: toHex(contract.gameId), client: s.client.hash, nonce: n, time: Math.floor(nowMs() / 1000) }, sign);
    return { status: 200, body: a };
  }

  /** GET /hosting/client?game=<id>: the client's bytes, signed as served (asset kind, its hash its name). { status, headers, body } or { status, why }. */
  function client(req, { game }) {
    const gh = String(game || '').toLowerCase();
    if (!HEX32.test(gh)) return { status: 400, why: 'GET /hosting/client?game=<64 hex>' };
    const gc = gameClient(gh);
    if (!gc.ok) { const no = junkLimit(ipOf(req)); return no ? { status: 429, why: no } : { status: gc.status, why: gc.why }; }
    const no = readyLimit(ipOf(req));
    if (no) return { status: 429, why: no };
    const h = fromHex(gc.client.hash);
    const signed = servedHeader({ kind: SERVED_KIND.ASSET, subject: h, bodyHash: h, time: Math.floor(nowMs() / 1000), nodeKey: nodePubkey, sign });
    return { status: 200, body: gc.client.bytes, headers: { 'content-type': 'application/octet-stream', 'content-length': gc.client.bytes.length, 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; sandbox", [SERVED_HEADER]: signed, 'x-arena-client': gc.client.hash, ...SERVED_COMMON } };
  }

  async function probe(req, res, { seed, n, prober = null, at = null, sig = null, kind = null }) {
    const s = String(seed || '').toLowerCase();
    const len = Number(n);
    const refuse = (status, why) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: false, why })); };
    if (!HEX32.test(s) || !/^[1-9][0-9]{0,8}$/.test(String(n ?? '')) || len > HOSTING_PROBE_BYTES)
      return refuse(400, `GET /hosting/probe?seed=<64 hex>&n=<1 to ${HOSTING_PROBE_BYTES}>`);
    if (keyed) {
      const q = { seed: s, n: len, prober: String(prober || '').toLowerCase(), at, sig: String(sig || '').toLowerCase(), kind };
      const c = checkHostingProbeAsk(q, { subject: nodePubkey, verify, nowMs: nowMs() });
      if (!c.ok) return refuse(401, c.why);
      let isKey = false; try { isKey = isCensusKey(q.prober) === true; } catch { isKey = false; }
      if (!isKey) return refuse(403, 'the probe answers a census key only, and that key is not in the census this node read');
      if (running >= atOnce) { res.setHeader('retry-after', String(PROBE_RETRY_AFTER_S)); return refuse(429, 'this node is sending another probe now: ask again in your slot'); }
      // kanban #4640: a "Test now" ask (signed as such) is counted apart, so nobody's GET /hosting/test spends a drawn prober's daily asks here
      const isNow = kind === HOSTING_ASK_NOW, cap = isNow ? nowPerKeyDay : perKeyDay;
      const k = `${hostingDayOf(nowMs(), dayMs)}:${isNow ? 'now:' : ''}${q.prober}`, had = byKey.get(k) || 0;
      if (had >= cap) return refuse(429, `at most ${cap} ${isNow ? '"Test now" ' : ''}probes a day from one key`);
      const no = (isNow ? nowLimit : keyedLimit)('all');
      if (no) { res.setHeader('retry-after', String(PROBE_RETRY_AFTER_S)); return refuse(429, no); }
      byKey.set(k, had + 1);
      if (byKey.size > 20000) for (const x of byKey.keys()) if (!x.startsWith(`${hostingDayOf(nowMs(), dayMs)}:`)) byKey.delete(x);
    } else {
      if (running >= atOnce) return refuse(503, 'this node is sending another probe now: try again in a few seconds');
      const no = probeLimit(ipOf(req));
      if (no) return refuse(429, no);
    }
    running++;
    try {
      const seedBytes = fromHex(s);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': len, 'cache-control': 'no-store, no-transform',
        'x-content-type-options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      let gone = false;
      res.on('close', () => { gone = true; });
      // A PROBE NOBODY READS ENDS (kanban #4519): the answer has twice its own time at the floor rate (HOSTING_MIN_MBPS) plus 5 s; a reader that
      // stops reading (a paused socket never drains) is cut then and the probe line is free for the next prober
      const deadlineMs = 2 * Math.ceil((len * 8 * 1000) / (HOSTING_MIN_MBPS * 1e6)) + 5000;
      const cut = setTimeout(() => { if (!gone) { gone = true; try { res.destroy(); } catch { /* gone */ } } }, deadlineMs);
      res.on('close', () => clearTimeout(cut));
      for (let j = 0, at = 0; at < len && !gone; j++, at += PROBE_CHUNK) {
        const c = probeChunk(seedBytes, j);
        const part = at + PROBE_CHUNK <= len ? c : c.subarray(0, len - at);
        if (!res.write(part)) await new Promise((ok) => { const done = () => { res.off('drain', done); res.off('close', done); ok(); }; res.on('drain', done); res.on('close', done); });
      }
      if (!gone) res.end();
    } finally { running--; }
  }

  return { ready, probe, client };
}
