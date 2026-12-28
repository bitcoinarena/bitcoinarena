// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAMES THIS PAGE HOLDS, FROM THE SIGNED MANIFESTS THE NODES SERVED (§25A.2; kanban #3967). "Everything a round needs comes from the
// signed manifest the nodes serve: cores, configs, ... donation set, attestor keys and threshold, fee, terms, period. The page keeps no
// second copy." A manifest is held here only after its developer's signature was checked against the id it hashes to (games.js fetchGames,
// or a node's own hosted plugin); what a round needs of its game is read from that entry, never from a compiled table. The configs a game
// plays as one world and a series being one table are facts no manifest of before 2.0 carries: legacy-game-facts.js, by id.
//
// LISTED OR UNLISTED (game-listing.js) is read at the time it is asked, from the census the page verified last (`setListingCensus`):
// a census verified later can list a game the page already holds.
import { toHex, fromHex } from './hash.js';
import { decodeManifest, gameIdOf, isAttested } from './manifest.js';
import { LEGACY_GAME_FACTS } from './legacy-game-facts.js';
import { TWO_ZERO_VERSION } from './constants.js';
import { gameListing } from './game-listing.js';

const regHeld = new Map();
let regCensusSource = () => null;

/** The census listing is read from: `fn()` answers { entries } (the newest verified census) or null. */
export function setListingCensus(fn) { regCensusSource = typeof fn === 'function' ? fn : () => null; }

/** The entry a manifest makes - the shape every reader of a game's facts takes (name, cores, configs, attested terms, fee, period). */
export function entryOfManifest(m) {
  const id = toHex(gameIdOf(m));
  // a 2.0 manifest (protocol 40 or later) states its round facts and is never looked up in the frozen legacy table (ruling 12031 on #3967)
  const twoZero = Number.isInteger(m.requiredProtocolVersion) && m.requiredProtocolVersion >= TWO_ZERO_VERSION;
  const legacy = twoZero ? (m.roundFacts ? { sharedWorld: m.roundFacts.sharedWorld.map(toHex), seatsPerTable: m.roundFacts.seatsPerTable > 0 } : {}) : (LEGACY_GAME_FACTS[id] || {});
  const e = { id, name: m.gameName, devKey: toHex(m.gameDevPubkey), manifest: m,
    cores: Object.fromEntries(m.cores.map((c) => [toHex(c.hash), c.configs.map(toHex)])),
    sharedWorld: [...(legacy.sharedWorld || [])], seatsPerTable: legacy.seatsPerTable === true,
    gameDonationSetId: toHex(m.gameDonationSetId),
    ...(m.requiredProtocolVersion ? { requiredProtocolVersion: m.requiredProtocolVersion } : {}) };
  if (isAttested(m)) {
    e.attested = { outcomes: [...m.outcomes], attestors: m.attestors.map(toHex), threshold: m.attestThreshold, devKey: e.devKey,
      ...(m.attestDraw ? { attestDraw: { ...m.attestDraw } } : {}) };
    if (m.marketTerms) {
      e.fee = { nodeBps: m.marketTerms.nodeFeeBps, donationBps: m.marketTerms.donationBps, ...(m.marketTerms.reserveBps ? { reserveBps: m.marketTerms.reserveBps } : {}) };
      e.terms = { resolveAfterCloseMs: m.marketTerms.resolveAfterCloseMs, deadlineAfterResolveMs: m.marketTerms.deadlineAfterResolveMs };
    }
    if (m.roundPeriodMs > 0n) e.periodMs = m.roundPeriodMs;
  }
  return Object.freeze(e);
}

/** Hold a manifest whose developer signature the caller checked (decoded, or its hex). Answers its entry. */
export function holdManifest(manifest) {
  const m = typeof manifest === 'string' ? decodeManifest(fromHex(manifest)) : manifest;
  const e = entryOfManifest(m);
  if (!regHeld.has(e.id)) regHeld.set(e.id, e);
  return regHeld.get(e.id);
}

/** Forget the manifest of one game id (hex): a seat lets go what it held only to judge a proof (kanban #7342). */
export function releaseManifest(id) { regHeld.delete(String(id).toLowerCase()); }

/** The held entry of a game id (bytes or hex), or null. */
export function heldGame(gameId) {
  const id = gameId instanceof Uint8Array ? (gameId.length === 32 ? toHex(gameId) : null) : String(gameId || '').toLowerCase();
  return id ? regHeld.get(id) || null : null;
}

/** Whether the census verified last lists the game: { listed, nodes, bps, why }; no census verified yet: listed false, `noCensus`. */
export function listingOf(gameId, census = regCensusSource()) {
  if (!census || !Array.isArray(census.entries)) return { listed: false, nodes: 0, bps: 0, noCensus: true, why: 'no census verified yet: the game counts as unlisted' };
  return gameListing(census.entries, gameId);
}

/** Every held entry (tests, the page's tiles). */
export const heldGames = () => [...regHeld.values()];
/** Forget every held manifest (a test's fresh start). */
export function clearHeldGames() { regHeld.clear(); regCensusSource = () => null; }
