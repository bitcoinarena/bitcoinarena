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
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { clientOf, hostedRound, PLAY_MIN_PROTOCOL } from './hosted-client.js';
import { assetRefsOf } from './plugin-check.js';
import { protocolMostOf, mostOfGame } from './game-protocol-most.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const NAMED = 'SUPPORTED_PROTOCOL_VERSIONS';
const OPENER = /SUPPORTED_PROTOCOL_VERSIONS\s*=\s*Object\.freeze\(\s*\[/g;
const LIST_END = /([^\]]*)\]\s*\)/y;
const CUT_SHORT = /^[^\]]*(\]\s*)?$/;
const NAME = /^[A-Za-z_$][\w$]*$/;
const declOf = (names) => new RegExp(`(?:const|let|var)\\s+(${[...names].join('|').replace(/\$/g, '\\$')})\\s*=\\s*(\\d+)\\s*[;,]`, 'g');

// THE LIMITS OF A LIST (kanban #6147): the script is a game author's, and it is read on the seat's main thread. Over every client of this tree
// and its history the most is one list of 164 bytes with one named constant in a script, and 3.9 MB of scripts that name the list in one client.
export const MAX_LIST_SCRIPT_BYTES = 12 * 1048576, MAX_LISTS = 16, MAX_LIST_BYTES = 4096, MAX_LIST_NAMES = 8;

/**
 * The protocol versions one script's decoder reads: the intersection of every SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([...]) in its text
 * (a name in the list is resolved from a `const NAME = <n>` of the same file; one that is not resolved is left out). null: the script has none.
 * { refused: why }: past a limit above, so not read at all. `budget.left` is what the client's earlier scripts left of the byte limit; every
 * script that names the list takes its own length from it, with or without a list.
 */
export function supportedOfScript(bytes, budget = { left: MAX_LIST_SCRIPT_BYTES }) {
  const b = Buffer.from(bytes);
  if (!b.includes(NAMED)) return null;
  budget.left -= b.length;
  if (budget.left < 0) return { refused: `the scripts that name ${NAMED} are more than ${MAX_LIST_SCRIPT_BYTES} bytes together` };
  const s = b.toString('latin1');
  const opener = new RegExp(OPENER), lists = [];
  let openers = 0;
  for (let m; (m = opener.exec(s));) {
    if (++openers > MAX_LISTS) return { refused: `it opens more than ${MAX_LISTS} ${NAMED} lists` };
    const from = opener.lastIndex, window = s.slice(from, from + MAX_LIST_BYTES);
    LIST_END.lastIndex = 0;
    const end = LIST_END.exec(window);
    if (end) {
      lists.push(end[1].split(',').map((x) => x.trim()).filter(Boolean));
      opener.lastIndex = from + end[0].length;
    } else if (window.length === MAX_LIST_BYTES && CUT_SHORT.test(window)) return { refused: `a ${NAMED} list is longer than ${MAX_LIST_BYTES} bytes` };
  }
  if (!lists.length) return null;
  const wanted = new Set(lists.flat().filter((t) => NAME.test(t))), declared = new Map();
  if (wanted.size > MAX_LIST_NAMES) return { refused: `its ${NAMED} lists name more than ${MAX_LIST_NAMES} constants` };
  // one walk over the script for all of them, the first declaration of a name winning
  for (let from = 0; wanted.size;) {
    const decl = declOf(wanted);
    decl.lastIndex = from;
    const d = decl.exec(s);
    if (!d) break;
    wanted.delete(d[1]);
    declared.set(d[1], Number(d[2]));
    from = decl.lastIndex;
  }
  const sets = lists.map((toks) => new Set(toks.map((t) => (/^\d+$/.test(t) ? Number(t) : declared.get(t))).filter((v) => v !== undefined)));
  return sets.reduce((out, set) => new Set([...out].filter((v) => set.has(v))));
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

const spoken = new Set(SUPPORTED_PROTOCOL_VERSIONS);
const mostOf = (versions) => { let m = null; for (const v of versions) if (m === null || v > m) m = v; return m; };   // never spread into Math.max (kanban #7142)

/**
 * THE RANGE A GAME VERSION'S PINNED CLIENT READS. `entry` a hosted game (plugins.js hostedPlugins) or a registration ({ manifest, clientUrls,
 * assets }). -> { known: true, client, versions: [..], most, from: [{ asset, most }], queued } or { known: false, client|null, why, refused? }
 * (queued: the assets walked; refused: a script of the client is past a limit of supportedOfScript). versions: only those this build knows.
 * A client that cannot be read is { known: false } and kept like any other answer, so it is not read again on every ask (kanban #7142).
 */
export function clientRangeOf(entry) {
  if (entry && typeof entry === 'object' && kept.has(entry)) return kept.get(entry);
  let out;
  try { out = rangeOf(entry); } catch (e) { out = { known: false, client: null, why: `the pinned client could not be read: ${String((e && e.message) || e).slice(0, 200)}` }; }
  if (entry && typeof entry === 'object') kept.set(entry, out);
  return out;
}
function rangeOf(entry) {
  const c = clientOf(entry);
  if (!c.ok) return { known: false, client: null, why: c.why };
  // the scripts the client loads by hash, and the ones they load in turn. A Set walked while it grows: an asset is queued once, however many
  // files name it (kanban #6147: 1,024 assets that each name all before them queued 524,000 entries)
  const queue = new Set(assetRefsOf(c.bytes)), from = [];
  const budget = { left: MAX_LIST_SCRIPT_BYTES };
  let versions = null, refused = null;
  const read = (asset, bytes) => {
    let v = supportedOfScript(bytes, budget);
    if (!v) return;
    if (v.refused) { refused = `script ${asset.slice(0, 8)} of client ${c.hash.slice(0, 8)}: ${v.refused}`; return; }
    v = new Set([...v].filter((x) => spoken.has(x)));
    from.push({ asset, most: mostOf(v) });
    versions = versions ? new Set([...versions].filter((x) => v.has(x))) : v;
  };
  for (const h of queue) {
    if (refused) break;
    const b = assetBytes(entry, h);
    if (!b) continue;
    for (const r of assetRefsOf(b)) queue.add(r);
    read(h, b);
  }
  if (!refused) read(c.hash, c.bytes);   // and the client file's own inline scripts
  if (refused) return { known: false, refused: true, client: c.hash, why: refused };
  if (!versions) return { known: false, client: c.hash, why: `no script of client ${c.hash.slice(0, 8)} names the protocol versions it reads` };
  const list = [...versions].sort((a, b) => a - b);
  return { known: true, client: c.hash, versions: list, most: list.length ? list[list.length - 1] : null, from, queued: queue.size };
}

const nameOf = (entry) => (entry && entry.manifest ? `${entry.manifest.gameName}@${entry.manifest.version}` : 'that game');

/**
 * DOES THE GAME'S PINNED CLIENT READ A ROUND OF THIS VERSION. `entry` the round's hosted game (null: not hosted here - nothing to say),
 * `contract` the round (or { protocolVersion }). -> { ok, why, client, most, unknown?, refused? }. ok false only when the client's range is known and
 * leaves the round's version out, or a script of the client is past a limit: why names the game, the client and the reason, plain.
 */
export function clientReadsRound(entry, contract) {
  const v = Number(contract && contract.protocolVersion);
  if (!entry) return { ok: true, why: 'game not hosted here', client: null, most: null };
  if (!hostedRound(v)) return { ok: true, why: `protocol ${v} is below ${PLAY_MIN_PROTOCOL}: played in the frontend`, client: null, most: null };
  const r = clientRangeOf(entry);
  if (r.refused) return { ok: false, refused: true, client: r.client, most: null, why: `${nameOf(entry)}'s pinned client is not read: ${r.why}` };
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
        protocol: Number(contract.protocolVersion), client: r.client, most: r.most, why: r.why, ...(r.refused ? { refused: true } : {}) });
      if (seen.size > keep) seen.delete(seen.keys().next().value);
      log(`[client-reads] REFUSED round ${rid.slice(0, 16)}: ${r.why}`);
    }
    return r.why;
  };
  return { refusal, refusals: () => [...seen.values()] };
}
