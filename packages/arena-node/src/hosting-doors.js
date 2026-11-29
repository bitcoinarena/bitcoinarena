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
// NOT A TRAFFIC PUMP (#3912-#3915): the probe sends up to 16 MiB for one GET, so it is held hard - PROBE_PER_ASKER per asking address in
// PROBE_WINDOW_MS, PROBE_ALL in all, PROBE_AT_ONCE at a time (else 429 / 503, nothing sent). The daily test needs nine probers a node a day
// and "Test now" three: 12 in 10 minutes is about 2.7 Mbit/s at most on average. Before mainnet a prober proves a bonded census key (as the
// relay will, §25.3); /hosting/ready is cheap (one small file read and hashed) and held to READY_PER_ASKER a minute.
import { createHash } from 'node:crypto';
import { canonicalAddress, askerAddress } from './reach-check.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { signHostingReady, HOSTING_PROBE_BYTES } from '../../arena-protocol/src/hosting.js';
import { servingCheck, ownOriginCheck } from './hosted-client.js';

export const PROBE_TAG = 'ARENA/v1/HostingProbe';
export const PROBE_CHUNK = 64 * 1024;
export const PROBE_WINDOW_MS = 10 * 60000;
export const PROBE_PER_ASKER = 4;
export const PROBE_ALL = 12;
export const PROBE_AT_ONCE = 2;
export const READY_PER_ASKER = 60;
export const READY_ALL = 1200;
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
function limiter({ perAsker, all, windowMs, nowMs }) {
  const asks = new Map(); let every = [];
  return (ip) => {
    const now = nowMs();
    const mine = (asks.get(ip) || []).filter((t) => now - t < windowMs);
    if (mine.length >= perAsker) return `at most ${perAsker} in ${Math.round(windowMs / 60000)} min from one address`;
    every = every.filter((t) => now - t < windowMs);
    if (every.length >= all) return 'this node is busy with such asks: try later';
    mine.push(now); asks.set(ip, mine); every.push(now);
    if (asks.size > 10000) for (const [a, v] of asks) if (!v.some((t) => now - t < windowMs)) asks.delete(a);
    return null;
  };
}

/**
 * The doors' logic for server.js. `roundOf(ridBytes)` the round contract this node holds (or null), `hosted` its hosted games, `committeeOf(rid,
 * role)` the roster's draw, `nodePubkey` / `sign(digest)` the node key, `ownAddress(req)` its public address (kanban #3977: a path cannot host). ready(req, params) -> { status, body }; probe(req, res, params) answers
 * itself (a stream) and resolves when done.
 */
export function createHostingDoors({ roundOf, hosted, committeeOf, nodePubkey, sign, ownAddress = (req) => `http://${String(req.headers.host || '')}`, nowMs = () => Date.now(), env = process.env,
  probeWindowMs = PROBE_WINDOW_MS, probePerAsker = PROBE_PER_ASKER, probeAll = PROBE_ALL, probeAtOnce = PROBE_AT_ONCE } = {}) {
  const readyLimit = limiter({ perAsker: READY_PER_ASKER, all: READY_ALL, windowMs: 60000, nowMs });
  const probeLimit = limiter({ perAsker: probePerAsker, all: probeAll, windowMs: probeWindowMs, nowMs });
  let running = 0;
  const ipOf = (req) => canonicalAddress(askerAddress(req, { env }));

  function ready(req, { round, nonce }) {
    const r = String(round || '').toLowerCase(), n = String(nonce || '').toLowerCase();
    if (!HEX32.test(r) || !HEX32.test(n)) return { status: 400, body: { ok: false, why: 'GET /hosting/ready?round=<64 hex>&nonce=<64 hex>' } };
    const no = readyLimit(ipOf(req));
    if (no) return { status: 429, body: { ok: false, why: no } };
    const rid = fromHex(r);
    let contract = null; try { contract = roundOf(rid); } catch { contract = null; }
    const s = servingCheck({ contract, hosted, committeeOf: (role) => committeeOf(rid, role), nodePubkey });
    if (!s.ok) return { status: s.status, body: { ok: false, why: s.why } };
    // ONE NODE, ONE ORIGIN (kanban #3977, §25B.2): never ready where /play would refuse for the address
    const own = ownOriginCheck(ownAddress(req));
    if (!own.ok) return { status: own.status, body: { ok: false, why: own.why } };
    const a = signHostingReady({ node: nodePubkey, round: r, game: toHex(contract.gameId), client: s.client.hash, nonce: n, time: Math.floor(nowMs() / 1000) }, sign);
    return { status: 200, body: a };
  }

  async function probe(req, res, { seed, n }) {
    const s = String(seed || '').toLowerCase();
    const len = Number(n);
    const refuse = (status, why) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: false, why })); };
    if (!HEX32.test(s) || !/^[1-9][0-9]{0,8}$/.test(String(n ?? '')) || len > HOSTING_PROBE_BYTES)
      return refuse(400, `GET /hosting/probe?seed=<64 hex>&n=<1 to ${HOSTING_PROBE_BYTES}>`);
    if (running >= probeAtOnce) return refuse(503, 'this node is sending another probe now: try again in a few seconds');
    const no = probeLimit(ipOf(req));
    if (no) return refuse(429, no);
    running++;
    try {
      const seedBytes = fromHex(s);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': len, 'cache-control': 'no-store, no-transform',
        'x-content-type-options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      let gone = false;
      res.on('close', () => { gone = true; });
      for (let j = 0, at = 0; at < len && !gone; j++, at += PROBE_CHUNK) {
        const c = probeChunk(seedBytes, j);
        const part = at + PROBE_CHUNK <= len ? c : c.subarray(0, len - at);
        if (!res.write(part)) await new Promise((ok) => { const done = () => { res.off('drain', done); res.off('close', done); ok(); }; res.on('drain', done); res.on('close', done); });
      }
      if (!gone) res.end();
    } finally { running--; }
  }

  return { ready, probe };
}
