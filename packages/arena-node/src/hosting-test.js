// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTING TEST, AS ONE PROBER RUNS IT (multiplayer_p2p.md §25B.6, kanban #3982, #3925 step 8) against a node's public address:
//
//   1 identity     the address is an origin of its own (hosting-origin.js), over TLS a browser accepts (https; plain http only where the caller
//                  allows it - a regtest devnet), and GET /identity?nonce= there is the node key's signature over the asker's nonce
//   2 first byte   GET /hosting/ready?game=<id>&nonce= answers within HOSTING_TTFB_MS, signed by the node, for the game asked and a client the
//                  manifest names (a game-level ask: no round, the round id signed as 32 zero bytes)
//   3 bandwidth    GET /hosting/probe with the prober's signed ask: HOSTING_PROBE_BYTES that only the prober's seed names, the body from its first
//                  byte to its last within HOSTING_PROBE_MS (16 MiB at 20 Mbit/s = 6,711 ms, ruling on kanban #3976 (3)), every byte the generator's
//                  (a probe whose bytes are not the generator's is a failed probe, whatever its speed). Busy (429/503): not a result - the prober
//                  tries again inside its slot, and one that never got its turn does not count for the node that day
//   4 right bytes  the client of one game the node hosts, chosen by the prober (GET /hosting/client?game=), hashes to the manifest's clients[]
//                  and carries the node's serving signature (§25B.7: an answer without it is a failed probe); three of its assets, chosen by the
//                  seed, hash to their names
//
// Answers { passed, step, why, ttfbMs, bodyMs, mbps } - `step` the first that failed (null on a pass) - or { busy: true, why } (no result).
import { createHash, randomBytes } from 'node:crypto';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { hostingOriginOf } from '../../arena-protocol/src/hosting-origin.js';
import { checkHostingReady, HOSTING_PROBE_BYTES, HOSTING_MIN_MBPS, HOSTING_TTFB_MS } from '../../arena-protocol/src/hosting.js';
import { signHostingProbeAsk } from '../../arena-protocol/src/hosting-standing.js';
import { SERVED_HEADER, SERVED_KIND, servedStands } from '../../arena-protocol/src/served-sig.js';
import { probeChunk, PROBE_CHUNK } from './hosting-doors.js';
import { publicStreamFetch } from './public-fetch.js';   // kanban #4866
import { jsonUpTo, binaryUpTo, textHead } from './peer-read.js';   // kanban #4663
import { MAX_ASSET_BYTES } from './plugin-check.js';   // kanban #4663

/** The longest a probe's body may take: the rate is the rule, the bytes are fixed, the seconds follow (ruling on kanban #3976 (3)). */
export const HOSTING_PROBE_MS = Math.ceil((HOSTING_PROBE_BYTES * 8 * 1000) / (HOSTING_MIN_MBPS * 1e6));
/** A game-level ready ask signs this round id. */
export const GAME_READY_ROUND = '00'.repeat(32);
const identityDigest = (nonce) => taggedHash('ARENA/v1/NodeIdentityProof', nonce);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const ASSET_REF = /\/asset\/([0-9a-f]{64})/g;
// THE SUBJECT'S ANSWERS, READ UP TO A BOUND (kanban #4663): the tested node chose every body here, and a hostile seat answering /identity,
// /hosting/client or /asset/ with a body that never ends made each of its 9 drawn probers (and any GET /hosting/test runner) buffer it whole
// for the whole timeout (measured: 48 MiB of /identity, 160 MiB of /hosting/client). /identity and /hosting/ready are a few hundred bytes;
// a client and an asset are at most MAX_ASSET_BYTES. Past its bound an answer is refused and the step fails.
export const HOSTING_SMALL_ANSWER_BYTES = 16 * 1024;

/**
 * `base` the node's public address; `subject` its key (hex); `prober`/`sign` the prober's census key; `game` { id, clients: [hex] } one game the node
 * hosts and the prober holds the manifest of; `allowHttp` a devnet's plain http; `n` the probe's length (HOSTING_PROBE_BYTES; a test may ask less,
 * and its floor scales with it).
 */
export async function runHostingTest({ base, subject, prober, sign, verify, game, fetchFn = null, nowMs = () => Date.now(), allowHttp = false,
  seed = randomBytes(32), n = HOSTING_PROBE_BYTES, timeoutMs = 30000, kind = null }) {
  // kanban #4866 (prepub K-09): the address tested is somebody else's word (a GET /hosting/test caller's, a census member's announcement), and
  // the plain fetch asked 127.0.0.1, the LAN, link-local, any IPv6 or encoded spelling, and told the asker how it answered (an SSRF and a port
  // scan oracle). Off a devnet (allowHttp: regtest, where the seats are on this machine) every ask goes through publicStreamFetch: a public
  // name or IP only, the resolved address checked in the connection's lookup, no redirect.
  if (!fetchFn) fetchFn = allowHttp ? fetch : publicStreamFetch;
  const fail = (step, why, more = {}) => ({ passed: false, step, why, ...more });
  const sub = String(subject).toLowerCase();
  // 1 IDENTITY: an origin of its own, https a browser takes, the node key proven there
  const o = hostingOriginOf(base);
  if (!o.origin) return fail(1, `this node cannot host: ${o.why}`);
  if (!o.origin.startsWith('https://') && !allowHttp) return fail(1, 'the address is not https: a browser would not take it for a game');
  const origin = o.origin;
  const get = (path, ms = 10000) => fetchFn(`${origin}${path}`, { signal: AbortSignal.timeout(ms), redirect: 'error', headers: { 'cache-control': 'no-store' } });
  try {
    const nonce = randomBytes(32);
    const r = await get(`/identity?nonce=${toHex(nonce)}`);
    const j = r.ok ? await jsonUpTo(r, HOSTING_SMALL_ANSWER_BYTES) : null;
    if (!j || String(j.node || '').toLowerCase() !== sub) return fail(1, `${origin}/identity does not answer for this node`);
    let good = false; try { good = verify(fromHex(String(j.sig)), identityDigest(nonce), fromHex(sub)) === true; } catch { good = false; }
    if (!good) return fail(1, `${origin}/identity does not prove the node key`);
  } catch (e) { return fail(1, `${origin} did not answer: ${e.message}`); }
  if (!game || !/^[0-9a-f]{64}$/.test(String(game.id || '')) || !Array.isArray(game.clients) || !game.clients.length) return fail(2, 'no game of this node is known to the prober');
  // 2 FIRST BYTE of /hosting/ready, signed, for the game asked
  let ttfbMs;
  try {
    const nonce = toHex(randomBytes(32));
    const t0 = performance.now();
    const r = await get(`/hosting/ready?game=${game.id}&nonce=${nonce}`, 5000);
    ttfbMs = performance.now() - t0;
    const a = await jsonUpTo(r, HOSTING_SMALL_ANSWER_BYTES).catch(() => null);
    if (ttfbMs > HOSTING_TTFB_MS) return fail(2, `its first byte came after ${Math.round(ttfbMs)} ms, at most ${HOSTING_TTFB_MS} are taken`, { ttfbMs });
    if (r.status !== 200 || !a) return fail(2, `GET /hosting/ready answered ${r.status}${a && a.why ? `: ${a.why}` : ''}`, { ttfbMs });
    const c = checkHostingReady(a, { round: GAME_READY_ROUND, nonce, node: sub, verify, nowSec: Math.floor(nowMs() / 1000) });
    if (!c.ok) return fail(2, `its ready answer does not stand: ${c.why}`, { ttfbMs });
    if (a.game !== game.id || !game.clients.map((x) => String(x).toLowerCase()).includes(a.client)) return fail(2, 'its ready answer names another game or a client the manifest does not', { ttfbMs });
  } catch (e) { return fail(2, `GET /hosting/ready failed: ${e.message}`); }
  // 3 BANDWIDTH, every byte checked
  let bodyMs, mbps;
  try {
    // kanban #4640: `kind` 'now' for a "Test now" run (GET /hosting/test) - signed, and counted apart from the daily test at the node's door
    const q = signHostingProbeAsk({ subject: sub, seed, n, prober, atMs: nowMs(), kind }, sign);
    const r = await fetchFn(`${origin}/hosting/probe?seed=${q.seed}&n=${q.n}&prober=${q.prober}&at=${q.at}${q.kind ? `&kind=${q.kind}` : ''}&sig=${q.sig}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (r.status === 429 || r.status === 503) { await textHead(r, 0).catch(() => ''); return { busy: true, why: `the probe door is busy (${r.status}): asked again in the slot`, retryAfterS: Number(r.headers.get('retry-after')) || 30 }; }
    if (r.status !== 200 || !r.body) return fail(3, `GET /hosting/probe answered ${r.status}: ${(await textHead(r, 200).catch(() => '')).slice(0, 200)}`, { ttfbMs });
    const reader = r.body.getReader();
    let at = 0, first = null, j = 0, chunk = probeChunk(seed, 0), off = 0, bad = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (first === null) first = performance.now();
      for (let i = 0; i < value.length && !bad; i++) {
        if (off === PROBE_CHUNK) { j++; chunk = probeChunk(seed, j); off = 0; }
        if (value[i] !== chunk[off++]) bad = true;
      }
      at += value.length;
      if (bad || at > n) { try { await reader.cancel(); } catch { /* gone */ } break; }
    }
    const last = performance.now();
    if (bad) return fail(3, 'the probe\'s bytes are not the ones its seed names', { ttfbMs });
    if (at !== n) return fail(3, `the probe ended after ${at} of ${n} bytes`, { ttfbMs });
    bodyMs = first === null ? 0 : last - first;
    mbps = bodyMs > 0 ? (n * 8) / (bodyMs * 1000) : Infinity;
    const limit = Math.ceil((n * 8 * 1000) / (HOSTING_MIN_MBPS * 1e6));
    if (bodyMs > limit) return fail(3, `your line reached ${mbps.toFixed(1)} Mbit/s, ${HOSTING_MIN_MBPS} are needed`, { ttfbMs, bodyMs, mbps });
  } catch (e) { return fail(3, `GET /hosting/probe failed: ${e.message}`, { ttfbMs }); }
  // 4 THE RIGHT BYTES: the client, signed as served, and three of its assets
  try {
    const r = await get(`/hosting/client?game=${game.id}`, 20000);
    if (r.status !== 200) return fail(4, `GET /hosting/client answered ${r.status}`, { ttfbMs, bodyMs, mbps });
    const body = await binaryUpTo(r, MAX_ASSET_BYTES);
    const h = sha(body);
    if (!game.clients.map((x) => String(x).toLowerCase()).includes(h)) return fail(4, 'the client it serves is not the one its manifest names', { ttfbMs, bodyMs, mbps });
    const s = servedStands(r.headers.get(SERVED_HEADER), { kind: SERVED_KIND.ASSET, subject: fromHex(h), bodyHash: fromHex(h), node: fromHex(sub), verify });
    if (!s || !s.ok) return fail(4, `the client is served without the node's signature: ${(s && s.why) || 'none'}`, { ttfbMs, bodyMs, mbps });
    const refs = [...new Set([...body.toString('latin1').matchAll(ASSET_REF)].map((m) => m[1]))];
    const pick = refs.map((x) => ({ x, k: sha(Buffer.concat([Buffer.from(seed), Buffer.from(x, 'hex')])) })).sort((a, b) => (a.k < b.k ? -1 : 1)).slice(0, 3).map((y) => y.x);
    for (const a of pick) {
      const ar = await get(`/asset/${a}`, 20000);
      const ab = ar.status === 200 ? await binaryUpTo(ar, MAX_ASSET_BYTES).catch(() => null) : null;
      if (!ab || sha(ab) !== a) return fail(4, `asset ${a.slice(0, 16)} is not served by its hash`, { ttfbMs, bodyMs, mbps });
    }
  } catch (e) { return fail(4, `the client could not be read: ${e.message}`, { ttfbMs, bodyMs, mbps }); }
  return { passed: true, step: null, why: null, ttfbMs, bodyMs, mbps };
}
