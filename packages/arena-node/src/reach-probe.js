// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// CAN THE NETWORK REACH THIS NODE? (kanban #3798, the owner 2026-11-26: "eine eigene Test/Diagnose-Seite, ob der Tunnel von aussen erreichbar
// ist"). The owner page's "Check my node" asks three seats GET /reach-probe?node=<key>; each seat dials the addresses IT holds for that node -
// the census advert's endpoint(s) and the node's newest signed announcement - asks GET /identity there and says, per address, whether that
// node's key answered, how long it took, and if not, why (the name does not resolve, a broken certificate, no answer in time, an HTTP error,
// another node). Seen live: a census still naming a dead quick tunnel (#3565), a Funnel address no seat could reach (#3723), a node that
// answered in 8-13 s (bitcoind's RPC queue full).
//
// NOT AN OPEN PROXY (the #3700 rules): the asker names a node KEY, never an address - the seat dials only what the census and its address book
// name for that key, each held to peerEndpointRefusal (no loopback/private literal or local name) and to the process's connect-time dial
// guard (dial-guard.js: a name resolving to a private address fails). One fixed path, no redirect followed, at most 64 bytes read, and the
// answer says only reached / kind / HTTP status / ms - never what the address sent. At most PROBE_PER_MINUTE fresh probes per asking address,
// PROBE_ALL_PER_MINUTE in all; a node's answer is kept PROBE_KEEP_MS and shared by everyone asking meanwhile.
//
// AN ADDRESS NOT HELD YET (kanban #3932: a node newly installed is in no census and its announcement is refused until it is, so a seat holds
// no address for its key - the installer could only test its tunnel from the machine itself, where a Tailscale name resolves inside the
// tailnet and passes while nothing outside reaches it): `&url=<address>` names ONE address to dial for the key. Only an address a node may
// have at all (address-rules.js addressRefusal: https, a public name, port 443 or a Funnel port on *.ts.net) and that passes the peer rule
// and the dial guard - no port to scan, no private host. The same rate limits, the same answer (reached / kind / status / ms), kept per
// key and address.
import { canonicalAddress, askerAddress } from './reach-check.js';
import { addressRefusal } from './address-rules.js';
import { peerDialer } from './dial-guard.js';   // kanban #3934

export const PROBE_TIMEOUT_MS = 8000;
export const PROBE_PER_MINUTE = 6;
export const PROBE_ALL_PER_MINUTE = 30;
export const PROBE_KEEP_MS = 30000;
export const PROBE_TARGETS_MOST = 3;
const KEY = /^[0-9a-f]{64}$/;
const norm = (u) => String(u || '').trim().replace(/(?<!\/)\/+$/, '').toLowerCase();

// WHERE THE SEAT IS, ROUGHLY (kanban #3890: a Funnel name on the Tokyo ingress reached from Asia, not from Europe, #3723): the answer names the
// seat's region - ARENA_REGION as its operator sets it, else the first part of its time zone (Europe, America, Asia...) - so a page asking seats
// in several regions can say which region cannot reach a node. Nothing signed and nothing derived from it: a hint for the operator.
export function seatRegion(env = process.env, zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })()) {
  const named = String(env.ARENA_REGION || '').trim();
  if (named) return /^[A-Za-z0-9 ._-]{1,40}$/.test(named) ? named : null;
  const part = String(zone || '').split('/')[0];
  return /^(Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)$/.test(part) ? part : null;
}

/** The addresses a seat dials for a node: its census endpoints, then its newest announced one - each once, at most PROBE_TARGETS_MOST. */
export function probeTargets({ census = [], announced = null, refusal = () => null }) {
  const out = [];
  const add = (url, from) => {
    if (!url) return;
    const had = out.find((t) => norm(t.url) === norm(url));
    if (had) { if (!had.from.includes(from)) had.from.push(from); return; }
    if (out.length >= PROBE_TARGETS_MOST || refusal(url)) return;
    out.push({ url: String(url).replace(/(?<!\/)\/+$/, ''), from: [from] });
  };
  for (const u of census) add(u, 'census');
  add(announced, 'announced');
  return out;
}

/** What a failed fetch was, in one word: dns | tls | timeout | refused | blocked | connect. */
export function failureKind(e) {
  // a timeout is a DOMException (name TimeoutError, a numeric code); a network failure a TypeError with the system error as its cause
  const code = [e && e.name, e && e.code, e && e.cause && e.cause.code, e && e.cause && e.cause.name].filter((x) => typeof x === 'string').join(' ');
  const msg = String((e && e.cause && e.cause.message) || (e && e.message) || '');
  if (/TimeoutError|AbortError|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT/.test(code)) return 'timeout';
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME/.test(code)) return 'dns';
  if (/CERT|SSL|TLS|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_VERIFY|ERR_TLS/i.test(code) || /certificate|ssl|tls/i.test(msg)) return 'tls';
  if (/ECONNREFUSED/.test(code)) return 'refused';
  if (/EARENA_INTERNAL_ADDRESS/.test(code) || /loopback or private address/i.test(msg)) return 'blocked';
  return 'connect';
}

// AT MOST 64 BYTES READ, FOR REAL (kanban #3839, #1489 r30-gossip-1): probeOne read the whole answer with r.arrayBuffer() and only then sliced
// 64 bytes - a census node answering its /identity with a gzip bomb (48,943 bytes on the wire, 48 MiB decoded; ~1 MB -> ~1 GB) had every seat
// it sent GET /reach-probe to inflate and hold all of it, three addresses at once, again every PROBE_KEEP_MS: past the memory guard. Now the
// probe asks for no encoding and reads the decoded body chunk by chunk up to PROBE_READ_MOST bytes, then cancels the rest (as peer-read.js
// textHead): one chunk past the bound at most, whatever the node sends or declares.
export const PROBE_READ_MOST = 64;
async function headBytes(r, most) {
  if (r.body === undefined) return typeof r.arrayBuffer === 'function' ? new Uint8Array(await r.arrayBuffer()).slice(0, most) : new Uint8Array(0);   // a test stand-in
  if (!r.body) return new Uint8Array(0);
  const reader = r.body.getReader();
  const out = new Uint8Array(most); let n = 0;
  try {
    while (n < most) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.subarray(0, most - n);
      out.set(take, n); n += take.length;
    }
  } finally { reader.cancel().catch(() => {}); }
  return out.slice(0, n);
}

/** GET <origin>/identity once: does `node`'s key answer? { reached, ms, kind?, status? } - kind: http | other-node | <failureKind>. */
// kanban #3934: and by which path - 'direct', or the fallback proxy this seat reached the address through (peer-dial.js) - on every answer
export async function probeOne(url, node, { pathOf = defaultPathOf, ...o } = {}) {
  const r = await probeOnce(url, node, o);
  let path = 'direct'; try { const u = new URL(String(url).replace(/^ws(s?):/i, 'http$1:')); path = pathOf(u.hostname, Number(u.port) || (u.protocol === 'https:' ? 443 : 80)) || 'direct'; } catch { /* direct */ }
  return { ...r, path };
}
const defaultPathOf = (h, p) => peerDialer().pathOf(h, p);
async function probeOnce(url, node, { fetchFn = fetch, timeoutMs = PROBE_TIMEOUT_MS, nowMs = () => Date.now() } = {}) {
  const origin = String(url).replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, '');
  const t0 = nowMs();
  try {
    const r = await fetchFn(`${origin}/identity`, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/octet-stream', 'accept-encoding': 'identity' } });
    const ms = nowMs() - t0;
    if (r.status !== 200) { try { await r.body?.cancel(); } catch { /* gone */ } return { reached: false, ms, kind: 'http', status: r.status }; }
    const b = await headBytes(r, PROBE_READ_MOST);
    const hex = Buffer.from(b).toString('hex');
    return hex === node ? { reached: true, ms: nowMs() - t0 } : { reached: false, ms, kind: 'other-node' };
  } catch (e) { return { reached: false, ms: nowMs() - t0, kind: failureKind(e) }; }
}

/**
 * The door's logic. `targetsOf(nodeHex)` answers { census: [endpoint...], announced: endpoint | null } as this seat holds them; `probe(url,
 * node)` probeOne. Answers { status, body }.
 */
export function createReachProbe({ targetsOf, refusal = () => null, probe = probeOne, nowMs = () => Date.now(), env = process.env, region = seatRegion(env) } = {}) {
  const asks = new Map(), kept = new Map(), running = new Map();
  let all = [];
  return async function reachProbe(req, nodeParam, urlParam = null) {
    const node = String(nodeParam || '').toLowerCase();
    if (!KEY.test(node)) return { status: 400, body: { ok: false, why: 'GET /reach-probe?node=<64 hex>' } };
    const asked = urlParam === null || urlParam === undefined || urlParam === '' ? null : String(urlParam).trim().replace(/(?<!\/)\/+$/, '');
    if (asked !== null) {   // kanban #3932
      const no = addressRefusal(asked) || refusal(asked);
      if (no) return { status: 400, body: { ok: false, node, why: (no && no.why) || String(no) } };
    }
    const keyOf = asked === null ? node : `${node} ${norm(asked)}`;
    const now = nowMs();
    const k = kept.get(keyOf);
    if (k && now - k.at < PROBE_KEEP_MS) return { status: 200, body: { ...k.body, keptMs: now - k.at } };
    if (running.has(keyOf)) return { status: 200, body: await running.get(keyOf) };
    const ip = canonicalAddress(askerAddress(req, { env }));
    const recent = (asks.get(ip) || []).filter((t) => now - t < 60000);
    if (recent.length >= PROBE_PER_MINUTE) return { status: 429, body: { ok: false, why: `at most ${PROBE_PER_MINUTE} checks a minute` } };
    all = all.filter((t) => now - t < 60000);
    if (all.length >= PROBE_ALL_PER_MINUTE) return { status: 429, body: { ok: false, why: 'this seat is busy with checks: ask another one' } };
    let held; try { held = asked === null ? (await targetsOf(node)) || {} : {}; } catch { held = {}; }
    const census = (held.census || []).map(String), announced = held.announced ? String(held.announced) : null;
    const targets = asked === null ? probeTargets({ census, announced, refusal }) : [{ url: asked, from: ['asked'] }];
    if (!targets.length) return { status: 404, body: { ok: false, node, census, announced, why: 'this seat holds no address for that node' } };
    recent.push(now); asks.set(ip, recent); all.push(now);
    if (asks.size > 10000) for (const [a, v] of asks) if (!v.some((t) => now - t < 60000)) asks.delete(a);
    const job = (async () => {
      const results = await Promise.all(targets.map(async (t) => ({ ...t, ...(await probe(t.url, node)) })));
      const body = { ok: true, node, census, announced, results, atMs: nowMs(), ...(region ? { region } : {}) };   // kanban #3890
      kept.set(keyOf, { at: nowMs(), body });
      if (kept.size > 1000) kept.delete(kept.keys().next().value);
      return body;
    })();
    running.set(keyOf, job);
    try { return { status: 200, body: await job }; } finally { running.delete(keyOf); }
  };
}
