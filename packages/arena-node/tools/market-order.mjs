// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A MARKET ORDER OF market-bot.mjs PAYS, FROM THE MARKET'S OWN SIGNED MANIFEST (kanban #3898). On 2.0 the page keeps no compiled table of the
// games (§25A.2, kanban #3967): what a round needs of its game - a market's node fee and donation among it - is read from the signed manifest the
// seats serve (GET /games, games.js fetchGames), held in game-registry.js. market-bot.mjs never read it, so join.js feeBpsForRound took an Up or
// Down round for a protocol-27 game round and charged its whole 10 % - every seat refused every order ("1% of ... is ..."; the same as
// tn4-rps-paid.mjs MARKET=1 met on the devnet in #3981, which names the rate by hand). The bot now holds the manifests the seats serve, as the
// page does, and an order pays the rate of the market the round names - or is not placed at all: a fee is never guessed.
import { fetchGames } from '../../arena-client/src/games.js';
import { feeBpsForRound } from '../../arena-client/src/join.js';
import { claimKeyRefFor } from './entry-locks.mjs';
import { heldGame } from '../../arena-protocol/src/game-registry.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { networkOf } from '../../arena-protocol/src/constants.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { handoutId } from '../../arena-protocol/src/handout.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { ed25519 } from '@noble/curves/ed25519.js';

/**
 * Hold the signed manifests the seats serve (games.js fetchGames: each one's id and its developer's signature checked) and answer the ids of
 * the attested games named `game`: { held: [id hex], refused: [why] }.
 */
export async function holdMarkets({ nodes, game, fetcher = fetch }) {
  const got = await fetchGames({ nodes, fetcher });
  return { held: got.games.filter((g) => g.attested && (!game || g.name === game)).map((g) => g.id), refused: got.refused };
}

/**
 * The fee and net stake of one order of `stakeMsat` in market round `c`, as the seat's door checks it (round.js: a market's entry fee is its
 * node fee and its donation together, in its fee lock, its donation field 0, no reserve or developer outputs): { feeBps, feeMsat,
 * donationMsat, netMsat, shares, reserveKey }. Throws when this process holds no signed manifest of the round's market.
 */
export function orderSplit(c, stakeMsat) {
  const game = heldGame(c.gameId);
  if (!game) throw new Error(`no seat served the signed manifest of game ${toHex(c.gameId).slice(0, 16)}: its fee is not known here, nothing is paid`);
  if (!game.attested || !game.fee) throw new Error(`game ${game.name} (${game.id.slice(0, 16)}) is not a market: it takes no order`);
  const feeBps = feeBpsForRound(c);
  const feeMsat = entryFeeMsat(BigInt(stakeMsat), feeBps);
  return { feeBps, feeMsat, donationMsat: 0n, netMsat: netStakeMsat({ stakeMsat: BigInt(stakeMsat), feeMsat, donationMsat: 0n }), shares: [], reserveKey: null };
}

/**
 * THE ORDER'S ENTRY, as tn4-rps-paid.mjs builds a paid one: the order's pick, its limit price (standing until the market closes) and the bot
 * mark, its fee and donation `split`'s (orderSplit). AND ITS ENTRY PROOF (kanban #3824, ENTRY_PROOF_VERSION 40): the session key's signature
 * over the entry id, sent beside the entry to every seat in the x-arena-entry-proof header - a 2.0 seat refuses an entry of a round of
 * protocol 40 or later without it, and the bot sent none (kanban #3898). A round of an earlier version keeps the header unasked.
 * Answers { entry, eid, proof, headers }.
 */
export function orderEntry({ rid, c, player, session, preimage, rung, split, handout, entryFields, claimKeyRef }) {
  const entry = { roundId: rid, playerPubkey: player, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(preimage), stakeMsat: BigInt(rung.stakeMsat),
    feeMsat: split.feeMsat, donationMsat: split.donationMsat, joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: handoutId(handout),
    stakePoint: handout.commitments[0], ...entryFields, claimKeyAttestationRef: claimKeyRefFor(c, claimKeyRef),
    pick: Number(rung.outcome), limitPrice: Number(rung.price), orderExpiryMs: 0n, bot: true };
  const eid = entryId(entry);
  const proof = ed25519.sign(entryProofDigest(eid), session);
  return { entry, eid, proof, headers: { [ENTRY_PROOF_HEADER]: toHex(proof) } };
}

/** The network a round's contract names ('regtest', 'testnet4'), or null. */
export const roundNetwork = (c) => networkOf(c && c.networkId);

/**
 * Whether an order of round `c` is told to the live explorer as a bot's (mark-bot.mjs): not a regtest round's - a devnet's entries are not the
 * live explorer's, and the bot never writes them there.
 */
export const marksLive = (c) => roundNetwork(c) !== 'regtest';

/**
 * The genesis a regtest client builds the committee with when its devnet slashes (census key 0 dealt among its nodes, devnet.mjs DEVNET_SLASH,
 * written to census/key0.json): read from ARENA_REGTEST_CENSUS_KEY_0, as tn4-rps-paid.mjs and tn4-live-run.mjs read it. Null on any other.
 */
export function regtestGenesis(env, read) {
  if (!env.ARENA_REGTEST_CENSUS_KEY_0) return null;
  const k = JSON.parse(read(env.ARENA_REGTEST_CENSUS_KEY_0, 'utf8'));
  return { ...genesisFor('regtest'), censusKey0: { publicKey: fromHex(k.publicKey), holders: k.holders.map(fromHex), threshold: k.threshold } };
}
