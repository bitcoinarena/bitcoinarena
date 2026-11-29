// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAYING ROUND PLAYS A GAME THIS CLIENT KNOWS, ON A CORE AND CONFIG THAT GAME LISTS, OR IT IS REFUSED (§5, §0A.6;
//).
//
// Section 5 (v4.6): "The sim_wasm_hash is chosen by the round creator, so the client must not accept it blindly. For
// real-money rounds the client MUST verify the hash against its known-good list of reproducibly built core versions,
// and MUST refuse ... for unknown hashes." Since games are plugins the list is per game: a round names its game
// (game_id, §0A.3), and a core is known only as a core of the game the round names, under a config that game lists for
// it. This client refuses. There is no override: no flag, no query parameter, nothing that lets an unknown game through.
// (§0A.6's confirmed stake on an unlisted game, shown with its developer key and manifest id, is the lobby's,.)
//
// F2's second clause rests on it (FEDERATION.md): the player's key is theirs only if the code that decides the round is
// code they can know.
import { toHex, taggedHash } from './hash.js';
import { heldGame, listingOf } from './game-registry.js';
import { LEGACY_GAME_FACTS } from './legacy-game-facts.js';
import { speaksVersion, TAG } from './constants.js';
import { protocolVersionName } from './protocol-version.js';

// FROM 2.0 (§25A.2, kanban #3967) NO COMPILED TABLE: a game is the signed manifest a node served (game-registry.js holds it once its
// developer's signature stood), LISTED when the verified census shows it hosted by enough nodes and capital (game-listing.js), and an
// UNLISTED one takes a stake only after the player's explicit confirmation (§0A.6) - every game type, not only a market. A game whose
// manifest no node served is refused: nothing says what decides it.
const isGameBytes32 = (b) => b instanceof Uint8Array && b.length === 32;
const kgEntry = (gameId) => (isGameBytes32(gameId) ? heldGame(gameId) : null);

// THE ROUND FACTS OF A GAME (kanban #3970, ruling 12031 on #3967): the held manifest's entry (game-registry.js entryOfManifest - a 2.0
// manifest's signed round facts, a legacy one's frozen table entry), and only for a game whose manifest is not held here the frozen legacy
// table by id, as before
const factsOf = (gameId) => {
  if (!isGameBytes32(gameId)) return null;
  const held = heldGame(gameId);
  if (held) return { sharedWorld: held.sharedWorld, seatsPerTable: held.seatsPerTable === true };
  return LEGACY_GAME_FACTS[toHex(gameId)] || null;
};

/** The configs (hex) the round's game shares one world under - its manifest's round facts (factsOf), none for a game that names none. */
export function sharedWorldOf(gameId) {
  const f = factsOf(gameId);
  return f && Array.isArray(f.sharedWorld) ? [...f.sharedWorld] : [];
}

/** The id of the game dev's donation set its manifest names (§0A.8), as the manifest this page holds says - or null. */
export function gameDonationSetIdOf(gameId) {
  const game = kgEntry(gameId);
  return game && typeof game.gameDonationSetId === 'string' ? game.gameDonationSetId : null;
}

/**
 * THE MARKET A HELD MANIFEST NAMES (§0A.7a): an attested game's outcomes, attestor keys (hex), threshold and developer key, `known` when
 * the census lists it - or null for a game whose manifest this page does not hold, or one that is not attested.
 */
export function marketOf(gameId) {
  const game = kgEntry(gameId);
  return game && game.attested ? { gameId: toHex(gameId), name: game.name, known: listingOf(gameId).listed === true, ...game.attested } : null;
}

const isZero32 = (b) => isGameBytes32(b) && b.every((x) => x === 0);

// `confirmed`: game ids (hex) the player confirmed a second time on this page (§0A.6) - an unlisted game is let through only then.
// `networkId` is no longer read: the census that lists a game is its network's.
export function gameIsKnownGood(gameId, simCoreHash, configHash, { confirmed = null, protocolVersion, listing = null } = {}) {
  if (!isGameBytes32(gameId)) return { ok: false, why: 'that round names no 32-byte game, so nothing says which game decides it' };
  const game = heldGame(gameId);
  // A MARKET THE PLAYER CONFIRMED WHOSE MANIFEST ONLY ITS SEAT SERVED (market.js marketForRound): let through as before, with nothing to run
  if (!game && confirmed && confirmed.has && confirmed.has(toHex(gameId))) {
    if (!isZero32(simCoreHash) || (configHash !== undefined && !isZero32(configHash)))
      return { ok: false, why: 'that round names a core or a config, and its game is a market: a market has nothing to run (§0A.7a)' };
    return { ok: true, game: 'an unlisted market the player confirmed', confirmed: true };
  }
  if (!game)
    return { ok: false, why: `that round plays game ${toHex(gameId).slice(0, 16)}..., whose signed manifest no node served this page: `
      + 'nothing says what decides it, so a paying round on it is refused (§5, §25A.2)' };
  // THE VERSION THE GAME REQUIRES (manifest.js REQUIRED_VERSION_MARKER): this build must speak it, and the round must run it or a later one
  if (game.requiredProtocolVersion) {
    if (!speaksVersion(game.requiredProtocolVersion))
      return { ok: false, why: `${game.name} requires protocol version ${protocolVersionName(game.requiredProtocolVersion)}, which this client does not speak: update the page` };
    if (!(Number.isInteger(protocolVersion) && protocolVersion >= game.requiredProtocolVersion))
      return { ok: false, why: `${game.name} requires protocol version ${protocolVersionName(game.requiredProtocolVersion)}; that round runs ${Number.isInteger(protocolVersion) ? protocolVersionName(protocolVersion) : 'none'}` };
  }
  // LISTED, OR CONFIRMED BY THE PLAYER (§25A.2, §0A.6)
  const listed = (listing || listingOf(gameId)).listed === true;
  const confirmedHere = !!(confirmed && confirmed.has && confirmed.has(toHex(gameId)));
  if (!listed && !confirmedHere)
    return { ok: false, unlisted: true, why: `${game.name} (${toHex(gameId).slice(0, 16)}..., developer key ${game.devKey.slice(0, 16)}...) is not listed by the census: `
      + 'it takes a stake only after you confirm it (§0A.6)' };
  const how = listed ? {} : { confirmed: true };
  // A MARKET (§0A.7a): no core, no config
  if (game.attested) {
    if (!isZero32(simCoreHash) || (configHash !== undefined && !isZero32(configHash)))
      return { ok: false, why: 'that round names a core or a config, and its game is a market: a market has nothing to run (§0A.7a)' };
    return { ok: true, game: game.name, market: true, ...how };
  }
  if (!isGameBytes32(simCoreHash))
    return { ok: false, why: 'that round names no 32-byte core hash, so nothing says which simulation decides it' };
  const hex = toHex(simCoreHash);
  const configs = game.cores[hex];
  if (!configs)
    return { ok: false, why: `that round runs core ${hex.slice(0, 16)}..., which ${game.name}'s manifest does not list: `
      + 'a paying round on an unknown core is refused (§5)' };
  if (configHash === undefined) return { ok: true, game: game.name, ...how };
  if (!isGameBytes32(configHash))
    return { ok: false, why: 'that round names no 32-byte config hash, so nothing says which rules decide it' };
  if (!configs.includes(toHex(configHash)))
    return { ok: false, why: `that round runs core ${hex.slice(0, 16)}... under config ${toHex(configHash).slice(0, 16)}..., which is `
      + `not a config ${game.name} lists for that core: refused, as an unknown core is (§5, §27A.6)` };
  return { ok: true, game: game.name, ...how };
}

/**
 * THE NODE FEE AND DONATION A HELD GAME CHARGES: a market's own (its manifest's terms), else the market default 0.5 % + 0.5 %
 * (2026-10-09), else a game's network 5 % and the player's donation choice (null). null for a game whose manifest is not held.
 */
export function feeOfKnownGame(gameId) {
  const game = kgEntry(gameId);
  if (!game) return null;
  if (game.fee) return { nodeBps: game.fee.nodeBps, donationBps: game.fee.donationBps, reserveBps: game.fee.reserveBps || 0 };
  return game.attested ? { nodeBps: 50, donationBps: 50 } : { nodeBps: 500, donationBps: null };
}

/** A HELD MARKET'S TERMS: its resolution delay and void deadline (BigInt ms); null for a game, or a market without terms. */
export function termsOfKnownGame(gameId) {
  const game = kgEntry(gameId);
  if (!game || !game.terms) return null;
  return { resolveAfterCloseMs: BigInt(game.terms.resolveAfterCloseMs), deadlineAfterResolveMs: BigInt(game.terms.deadlineAfterResolveMs) };
}

/** A HELD MARKET'S ROUND PERIOD (kanban #1852, #1515): its manifest's round_period - 0n for a market on no grid, or a game not held. */
export function periodOfKnownGame(gameId) {
  const game = kgEntry(gameId);
  return game && game.attested && game.periodMs ? BigInt(game.periodMs) : 0n;
}

/**
 * A TABLE'S ANCHOR (2026-10-13 pick (c): "A waiting player gets one committee and one key for that table, then
 * 8-second rounds on that key until the table is empty"). For a round of a game whose known entry says `seatsPerTable` - a v2 round of
 * a grid series, one series being one table - the round the table is drawn and seated by: its series' round 0. Every round of the
 * table draws its committee on that round's id (beacon.js committeeSeedFromBeacon) and takes that round's seating certificate, so
 * all of them name one committee and one claim key (the seats' DKG is per committee). null for every other round: it draws and seats
 * itself, as before.
 */
export function tableAnchorOf(contract) {
  if (!contract || !(contract.seriesId instanceof Uint8Array) || !Number.isInteger(contract.roundIndex)) return null;
  if (!(Number.isInteger(contract.protocolVersion) && contract.protocolVersion >= 2)) return null;
  const known = factsOf(contract.gameId);   // kanban #3970: the manifest's signed seats per table, not the old table by id
  if (!known || known.seatsPerTable !== true) return null;
  const body = new Uint8Array(36); body.set(contract.seriesId, 0);      // round 0's id: H(series_id || 0), as contracts.js roundId
  return { anchorId: taggedHash(TAG.seriesRound, body), first: contract.roundIndex === 0 };
}
