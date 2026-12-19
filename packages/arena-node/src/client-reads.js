// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// CAN THE GAME'S PINNED CLIENT READ THIS ROUND (kanban #5110, prevention after 2026-12-14): Orange Pill Run v2's day d1d716af and v3's late day
// 04a7a92e were written at protocol 41 while the one client their manifests pin speaks up to 40 ("protocol version 41, this build speaks 1, 2, ..
// 40"); every seat took, listed and seated them, and only the owner's playtest found it. #4912 capped openGrid's raise with apps.lock's
// protocolMost - text someone has to keep right by hand. Here the range is read off the pinned client itself: the HTML file whose hash the
// manifest's clients[] names (hosted-client.js clientOf), every script it loads by hash (/asset/<sha256>), and in each script the
// SUPPORTED_PROTOCOL_VERSIONS list its decoder checks (arena-protocol constants.js, frozen into every client library). A round is readable
// when EVERY such list names its version - the client decodes the round with each library it loads (OPR v1 loads lib 74049eb0, to 40, and its
// game script, to 41: it reads 40). A client none of whose scripts carries a list is "unknown" and not refused (a game whose page we cannot
// read is not taken off the seats by a guess); a round below protocol 40 is played in the frontend, not by the pinned client.
//
// One function, used by every path a seat creates, takes, lists or seats a round on (server.js clientRefusal), by the duty poster's dry run
// before a grid is published and at committee time over the postings already made (duty-poster.js, kanban #5111), and by the pre-roll /
// release gate (tools/client-reads-gate.mjs, kanban #5113).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { toHex } from '../../arena-protocol/src/hash.js';
import { clientOf, hostedRound, PLAY_MIN_PROTOCOL } from './hosted-client.js';
import { assetRefsOf } from './plugin-check.js';
import { protocolMostOf, mostOfGame } from './game-protocol-most.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const LIST = /SUPPORTED_PROTOCOL_VERSIONS\s*=\s*Object\.freeze\(\s*\[([^\]]*)\]\s*\)/g;
const CONST = (name) => new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(\\d+)\\s*[;,]`);

/**
 * The protocol versions one script's decoder reads: the intersection of every SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([...]) in its text
 * (a name in the list is resolved from a `const NAME = <n>` of the same file; one that is not resolved is left out). null: the script has none.
 */
export function supportedOfScript(bytes) {
  const s = Buffer.from(bytes).toString('latin1');
  let out = null;
  for (const m of s.matchAll(LIST)) {
    const set = new Set();
    for (const tok of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
      if (/^\d+$/.test(tok)) { set.add(Number(tok)); continue; }
      if (!/^[A-Za-z_$][\w$]*$/.test(tok)) continue;
      const c = CONST(tok.replace(/\$/g, '\\$')).exec(s);
      if (c) set.add(Number(c[1]));
    }
    out = out ? new Set([...out].filter((v) => set.has(v))) : set;
  }
  return out;
}

// the bytes of an asset a game entry holds: a hosted entry's Map (hash -> { url }, hashed when hosted) or a registration's [{ url, hash? }]
function assetBytes(entry, hash) {
  const a = entry && entry.assets;
  let url = null;
  if (a instanceof Map) { const x = a.get(hash); url = x ? x.url : null; }
  else if (Array.isArray(a)) {
    for (const x of a) {
      if (!x || !x.url) continue;
      if (x.hash === hash) { url = x.url; break; }
      if (x.hash === undefined) { try { if (sha(readFileSync(new URL(x.url))) === hash) { url = x.url; break; } } catch { /* not this one */ } }
    }
  }
  if (!url) return null;
  try { const b = readFileSync(new URL(url)); return sha(b) === hash ? b : null; } catch { return null; }
}

const kept = new WeakMap();   // entry -> its range (an entry is made once per hosted version; a changed client file is not served anyway)

/**
 * THE RANGE A GAME VERSION'S PINNED CLIENT READS. `entry` a hosted game (plugins.js hostedPlugins) or a registration ({ manifest, clientUrls,
 * assets }). -> { known: true, client, versions: [..], most, from: [{ asset, most }] } or { known: false, client|null, why }.
 */
export function clientRangeOf(entry) {
  if (entry && typeof entry === 'object' && kept.has(entry)) return kept.get(entry);
  const out = rangeOf(entry);
  if (entry && typeof entry === 'object') kept.set(entry, out);
  return out;
}
function rangeOf(entry) {
  const c = clientOf(entry);
  if (!c.ok) return { known: false, client: null, why: c.why };
  // the scripts the client loads by hash, and the ones they load in turn
  const seen = new Set(), todo = [...assetRefsOf(c.bytes)], from = [];
  let versions = null;
  while (todo.length) {
    const h = todo.shift();
    if (seen.has(h)) continue;
    seen.add(h);
    const b = assetBytes(entry, h);
    if (!b) continue;
    for (const r of assetRefsOf(b)) if (!seen.has(r)) todo.push(r);
    const v = supportedOfScript(b);
    if (!v) continue;
    from.push({ asset: h, most: v.size ? Math.max(...v) : null });
    versions = versions ? new Set([...versions].filter((x) => v.has(x))) : v;
  }
  // and the client file's own inline scripts
  { const v = supportedOfScript(c.bytes); if (v) { from.push({ asset: c.hash, most: v.size ? Math.max(...v) : null }); versions = versions ? new Set([...versions].filter((x) => v.has(x))) : v; } }
  if (!versions) return { known: false, client: c.hash, why: `no script of client ${c.hash.slice(0, 8)} names the protocol versions it reads` };
  const list = [...versions].sort((a, b) => a - b);
  return { known: true, client: c.hash, versions: list, most: list.length ? list[list.length - 1] : null, from };
}

const nameOf = (entry) => (entry && entry.manifest ? `${entry.manifest.gameName}@${entry.manifest.version}` : 'that game');

/**
 * DOES THE GAME'S PINNED CLIENT READ A ROUND OF THIS VERSION. `entry` the round's hosted game (null: not hosted here - nothing to say),
 * `contract` the round (or { protocolVersion }). -> { ok, why, client, most, unknown? }. ok false only when the client's range is known and
 * leaves the round's version out: why names the game, the client and both versions, plain.
 */
export function clientReadsRound(entry, contract) {
  const v = Number(contract && contract.protocolVersion);
  if (!entry) return { ok: true, why: 'game not hosted here', client: null, most: null };
  if (!hostedRound(v)) return { ok: true, why: `protocol ${v} is below ${PLAY_MIN_PROTOCOL}: played in the frontend`, client: null, most: null };
  const r = clientRangeOf(entry);
  if (!r.known) return { ok: true, unknown: true, why: r.why, client: r.client, most: null };
  if (r.versions.includes(v)) return { ok: true, why: `client ${r.client.slice(0, 8)} reads protocol ${v}`, client: r.client, most: r.most };
  return { ok: false, client: r.client, most: r.most,
    why: `${nameOf(entry)}'s pinned client ${r.client.slice(0, 8)} cannot read protocol ${v} (it reads ${rangeText(r.versions)}): a round of it at ${v} is unplayable` };
}

/**
 * The highest version a game version is played at (kanban #5937): the lower of its pinned client's (when known) and its manifest's or
 * apps.lock's (protocolMostOf) - game-protocol-most.js mostOfGame, the very function the duty caps a grid with. Before, the client's
 * came first and the manifest's only as a fallback: a pin below the client (an intended cap, ruling #5234 (a)) had the duty write at the
 * pin and this floor ask the client's most, so the seat refused its own duty's grid.
 */
export function gameMostOf(entry) {
  const r = entry ? clientRangeOf(entry) : null;
  return mostOfGame(entry && entry.manifest ? protocolMostOf(entry.manifest) : null, r && r.known && Number.isInteger(r.most) ? r.most : null);
}

/** "1 .. 40" style: runs of the sorted list. */
export function rangeText(list) {
  const xs = [...list].sort((a, b) => a - b), out = [];
  for (let i = 0; i < xs.length;) {
    let j = i; while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    out.push(j > i ? `${xs[i]}..${xs[j]}` : String(xs[i]));
    i = j + 1;
  }
  return out.join(', ') || 'none';
}

/** The game entry of a round in a hosted map (game id hex -> entry), or null. */
export const entryOfRound = (hosted, contract) => {
  try { return hosted instanceof Map && contract && contract.gameId instanceof Uint8Array ? hosted.get(toHex(contract.gameId)) || null : null; } catch { return null; }
};

/**
 * THE SEAT'S GATE (kanban #5110): one per seat, over its hosted games. refusal(contract) -> null | why: the reason a round its game's pinned client
 * cannot read is refused - said once per round in a "[client-reads] REFUSED round <id>: <why>" line (`log`) and kept, the last `keep` of them,
 * for GET /duty's clientRefusals (the health watcher alerts on any, kanban #5114). `idOf(contract)` the round's id as hex.
 */
export function clientGate({ hosted, idOf, log = (l) => console.error(l), now = Date.now, keep = 64 }) {
  const seen = new Map();
  const refusal = (contract) => {
    let r;
    const g = entryOfRound(typeof hosted === 'function' ? hosted() : hosted, contract);
    try { r = clientReadsRound(g, contract); } catch { return null; }
    if (r.ok) return null;
    let rid = '?'; try { rid = String(idOf(contract)); } catch { /* none */ }
    if (!seen.has(rid)) {
      seen.set(rid, { atMs: String(now()), round: rid, game: g && g.manifest ? `${g.manifest.gameName}@${g.manifest.version}` : null,
        protocol: Number(contract.protocolVersion), client: r.client, most: r.most, why: r.why });
      if (seen.size > keep) seen.delete(seen.keys().next().value);
      log(`[client-reads] REFUSED round ${rid.slice(0, 16)}: ${r.why}`);
    }
    return r.why;
  };
  return { refusal, refusals: () => [...seen.values()] };
}
