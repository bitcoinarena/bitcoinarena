// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HIGHEST PROTOCOL VERSION A GAME VERSION SPEAKS (kanban #4502, RULED 2026-12-09 comment 13892 point 1): a network's newest version is a ceiling, not a
// demand on every game - a seat writes and takes a game's rounds at min(the newest the network has activated, this). Read from the game's signed manifest
// where it names it (maxProtocolVersion), else from the apps pin (apps.lock.json protocolMost: the pinned client library's SUPPORTED list), never guessed;
// null - no ceiling - for a game neither names.
// THE PIN IS THE PINNED DEVELOPER'S GAME ONLY (kanban #4742): game names are not unique across developers (#3306), so a look-alike
// "rock-paper-scissors"@16 any fresh key signed took RPS v16's ceiling 40 and its rounds ran below 41 without the §25B hosting rule. A pin
// applies only to a manifest whose developer (gameDevPubkey) is apps.lock.json protocolMostDeveloper; no developer pinned - no ceiling.
import { readFileSync } from 'node:fs';

const HEX32 = /^[0-9a-f]{64}$/;
let pinned = null;
const table = () => {
  if (pinned) return pinned;
  pinned = { developer: null, most: new Map() };
  try {
    const lock = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8'));
    if (lock && typeof lock.protocolMostDeveloper === 'string' && HEX32.test(lock.protocolMostDeveloper)) pinned.developer = lock.protocolMostDeveloper;
    for (const [k, v] of Object.entries((lock && lock.protocolMost) || {})) if (Number.isInteger(v)) pinned.most.set(String(k), v);
  } catch { /* no pin here: no ceiling */ }
  return pinned;
};
const hexOf = (b) => (b instanceof Uint8Array && b.length === 32 ? Buffer.from(b).toString('hex') : typeof b === 'string' ? b.toLowerCase() : '');

/** `manifest` { gameName, version, gameDevPubkey, maxProtocolVersion? } -> the highest version it speaks, or null. */
export function protocolMostOf(manifest) {
  if (!manifest) return null;
  if (Number.isInteger(manifest.maxProtocolVersion)) return manifest.maxProtocolVersion;
  const t = table();
  if (!t.developer || hexOf(manifest.gameDevPubkey) !== t.developer) return null;   // kanban #4742: another developer's look-alike
  const v = t.most.get(`${manifest.gameName}@${manifest.version}`);
  return Number.isInteger(v) ? v : null;
}

/**
 * THE ONE TOP OF A GAME VERSION (kanban #5111, #5937; rulings 13892 and #5234 (a)): the lower of what its manifest / apps.lock names
 * (protocolMostOf) and what its pinned client reads (client-reads.js); either alone when the other is null; null when neither is known.
 * The duty writes a grid up to it (duty-poster.js) and the seat's written-version floor takes a round at it (client-reads.js gameMostOf,
 * server.js) - one function for both, so a grid the duty writes is never under the floor of the seat that reads the same game.
 * Measured 2026-12-19: Rock Paper Scissors v19, pin 40, client 41 - the duty wrote at min(40, 41) = 40, the floor asked the client's 41
 * alone, and with 41 in force every seat refused the grid's free line.
 */
export function mostOfGame(manifestMost, clientMost) {
  const xs = [manifestMost, clientMost].filter((x) => Number.isInteger(x));
  return xs.length ? Math.min(...xs) : null;
}
