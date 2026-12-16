// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TAP'S WAY, WALKED BEFORE THE TAP (kanban #5187, the owner 2026-12-16: "from the lobby click to the game start at most 3 s"). Measured on the live
// seats: everything between the lobby tile and the drawn game started at the tap - the game's rounds read and agreed (2.6-6 s), the round's committee
// drawn (2-10 s), the hoster's ranks probed (0.4-2.3 s), the hosted client's 3.4 MB fetched uncached from the hoster (4.1 s). The page now does the
// same reads and checks while the player looks at the tiles and hands their answers to the tap. These are the pure parts: which rounds to read
// ahead, when a kept answer still counts, and which files a hosted client loads. Nothing here sends, enters or signs anything.

/** A probed hoster (handoffPickHoster's answer) kept from before the tap counts this long. */
export const AHEAD_PICK_MS = 20000;
/** A game's rounds read before the tap are drawn at the tap while no older than this (a seat's signed listing counts for LOBBY_SKEW_MS anyway). */
export const AHEAD_LOBBY_MS = 20000;
/** The tiles' rounds are read again this often while the tiles are shown (one tile after another). */
export const AHEAD_EVERY_MS = 8000;
/** And not for longer than this after the tiles were drawn (a page left open on the tiles stops asking). */
export const AHEAD_FOR_MS = 600000;
/** At most this many of a hosted client's files are fetched ahead. */
export const AHEAD_ASSETS_MAX = 16;

/**
 * THE PROBED HOSTER, IF IT STILL COUNTS: `kept` { pick, clients, at } from before the tap; it counts when it is younger than AHEAD_PICK_MS, was
 * probed for the same client hashes, and its hoster is one of the ranks the tap computed itself (same node, same origin). Answers the pick or null.
 */
export function aheadPick(kept, { hosters, clients, nowMs = Date.now() } = {}) {
  if (!kept || !kept.pick || !kept.pick.ok || !kept.pick.hoster) return null;
  if (!(nowMs - Number(kept.at) >= 0 && nowMs - Number(kept.at) < AHEAD_PICK_MS)) return null;
  const cl = (clients || []).map((x) => String(x).toLowerCase()).sort().join(',');
  if (!cl || kept.clients !== cl) return null;
  const h = kept.pick.hoster;
  const rank = (hosters || []).find((x) => x && String(x.node).toLowerCase() === String(h.node).toLowerCase());
  if (!rank || !rank.origin || String(rank.origin) !== String(h.origin)) return null;
  return kept.pick;
}

/**
 * THE FILES A HOSTED CLIENT LOADS: its page's bytes (`bytes`, hashing to `hashHex`) are one of the manifest's `clients` - else null, nothing is
 * fetched on a page that is not the game's - and its /asset/<sha256> references, in order, each once, at most AHEAD_ASSETS_MAX.
 */
export function aheadClientAssets(bytes, hashHex, clients) {
  const cl = new Set((clients || []).map((x) => String(x).toLowerCase()));
  if (!cl.has(String(hashHex).toLowerCase())) return null;
  const text = new TextDecoder().decode(bytes);
  const out = [];
  for (const m of text.matchAll(/\/asset\/([0-9a-f]{64})\b/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out.slice(0, AHEAD_ASSETS_MAX);
}

/** The game ids a tile's rounds are read for - the lobby's ARENA_GAME_IDS for that tile (every version of the four games, as the chooser sets it). */
export function aheadGameIds(tile) {
  const every = ['nextblock', 'rock-paper-scissors', 'btc-updown-15m', 'orange-pill-run'].includes(tile && tile.name);
  return every && Array.isArray(tile.versions) && tile.versions.length ? tile.versions.map(String) : [String(tile && tile.id)];
}

/** The tiles read ahead: those played at their nodes (a 2.0 manifest, protocol 40 or later), as loadTheGameClient decides. */
export const aheadTiles = (tiles) => (tiles || []).filter((t) => t && t.manifest && Number(t.manifest.requiredProtocolVersion || 0) >= 40);

/**
 * A READ KEPT FOR THE TAP: `kept` { got, at, ids } counts for a lobby whose game ids are `ids` (same set) while younger than AHEAD_LOBBY_MS.
 */
export function aheadLobbyFor(kept, ids, { nowMs = Date.now() } = {}) {
  if (!kept || !kept.got || !Array.isArray(kept.got.rows)) return null;
  if (!(nowMs - Number(kept.at) >= 0 && nowMs - Number(kept.at) < AHEAD_LOBBY_MS)) return null;
  const a = [...new Set((ids || []).map((x) => String(x).toLowerCase()))].sort().join(',');
  const b = [...new Set((kept.ids || []).map((x) => String(x).toLowerCase()))].sort().join(',');
  return a && a === b ? kept.got : null;
}
