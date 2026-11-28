// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// LISTED OR UNLISTED, FROM THE CHAIN CENSUS (§25A.2; kanban #3924 step 2, #3967): "A game is listed when the chain census shows it hosted
// (`hostedGames` in the bonded advertisements) by at least 7 nodes holding together at least 34 % of the census's bonded capital at the census
// height the page verified. Both numbers are code constants of the client and the duty rule. Nobody approves a game: operators list it by
// hosting it." It replaces the compiled known-good table: no list in the page decides what is shown or playable.
//
// A node is a node key: a census row is one bond output, so one operator's several outputs are one node and their bonds are summed once
// (as census-health.js counts nodes). The capital is every row's bond, in every role.
import { toHex } from './hash.js';

export const GAME_LISTED_MIN_NODES = 7;
export const GAME_LISTED_MIN_BPS = 3400n;

const listKeyOf = (e, i) => {
  const pk = e && (e.pubkey || (e.advert && e.advert.nodePubkey));
  return pk ? (typeof pk === 'string' ? pk.toLowerCase() : toHex(pk)) : `row:${i}`;
};
const listHexOf = (g) => (g instanceof Uint8Array ? toHex(g) : String(g || '').toLowerCase());

/**
 * THE GAMES THE CENSUS LISTS: `entries` the verified census rows ({ pubkey, bondSats, hostedGames }). Answers a Map game id (hex) ->
 * { listed, nodes, bps, why } for every game some node hosts; a game no node hosts is not in it (unlisted, hosted by none).
 */
export function censusListing(entries) {
  const bondOf = new Map(), hostsOf = new Map();
  (entries || []).forEach((e, i) => {
    const k = listKeyOf(e, i);
    bondOf.set(k, (bondOf.get(k) || 0n) + BigInt((e && e.bondSats) || 0n));
    if (!hostsOf.has(k)) hostsOf.set(k, new Set());
    for (const g of (e && Array.isArray(e.hostedGames) ? e.hostedGames : [])) hostsOf.get(k).add(listHexOf(g));
  });
  const total = [...bondOf.values()].reduce((t, b) => t + b, 0n);
  const byGame = new Map();
  for (const [k, games] of hostsOf) for (const g of games) {
    const got = byGame.get(g) || { nodes: 0, bonded: 0n };
    got.nodes += 1; got.bonded += bondOf.get(k);
    byGame.set(g, got);
  }
  const out = new Map();
  for (const [g, { nodes, bonded }] of byGame) {
    const bps = total > 0n ? (bonded * 10000n) / total : 0n;
    const listed = nodes >= GAME_LISTED_MIN_NODES && bps >= GAME_LISTED_MIN_BPS;
    out.set(g, { listed, nodes, bps: Number(bps), why: `hosted by ${nodes} node${nodes === 1 ? '' : 's'} with ${(Number(bps) / 100).toFixed(2)} % of the bonded capital: `
      + (listed ? 'listed' : `unlisted (listed from ${GAME_LISTED_MIN_NODES} nodes and ${Number(GAME_LISTED_MIN_BPS) / 100} %)`) });
  }
  return out;
}

/** One game's listing in the census `entries`: { listed, nodes, bps, why }; a game no node hosts is unlisted with 0 nodes. */
export function gameListing(entries, gameId) {
  const got = censusListing(entries).get(listHexOf(gameId));
  return got || { listed: false, nodes: 0, bps: 0, why: 'hosted by no node of the census: unlisted' };
}
