// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// One join of each way in (kanban #7803): the round, the dealt stake, its lock and a counted random source, the same in every run.
import './held-games-3967.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { heldGames } from '../../arena-protocol/src/game-registry.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { pageCurve, pointFromScalar } from '../src/page-curve.js';
import { stakeOf, feeBpsForRound } from '../src/join.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';

export const fill = (n, size = 32) => new Uint8Array(size).fill(n);
export const curve = { ...pageCurve, signSchnorr: (m, secret) => schnorr.sign(m, secret, new Uint8Array(32)) };
export const seed = fill(5);
export const counted = () => { let n = 0; return (size) => fill(++n, size); };
// the in-repo test plugins (arena-node/test/plugins), by id: a pinned app of the same name moves with its versions
const GAMES = { rps: '69872c767c56df40564332cb1934c982c330bce9872a3266f1cb859c91c1f44c', updown: '850a05e817c295c677cdddd0833e390955daa351008eb49fcb144b9ae023ff0b', tally: '8a92acb99368493d569f7c0b3cb5e035cb0031cd1fbaa4cf75acb98cc61dfaa1' };
/** protocol 42; testnet4 names no height for the seats' own locks, so its rounds need the attested key; regtest names 0 */
export const roundOf = (gameName, { named = false, ...more } = {}) => {
  const g = heldGames().find((x) => x.id === GAMES[gameName]), [core, configs] = Object.entries(g.cores)[0] || ['00'.repeat(32), ['00'.repeat(32)]];
  return { id: fill(7), protocolVersion: 42, networkId: named ? NETWORK_ID_REGTEST : NETWORK_ID_TESTNET4, censusHeight: 900000, gameId: fromHex(g.id), simCoreHash: fromHex(core),
    configHash: fromHex(configs[0]), stakeMsat: 1000000n, federationId: TEST_FEDERATION_ID, settlementSlots: 7, startTimeMs: 1797753780000n, entryCloseMs: 1797753825000n, blockTicks: 4920, ...more };
};
export const stake = { stakeCommitment: sha256(fill(3)), vssSharesRef: fill(4), stakePoint: pointFromScalar(77n) };
export const claimKey = { ok: true, ref: fill(0x9a) };
const F = fill(0x21);
export const lockOf = (round, over = {}) => ({
  outpoint: { txid: fill(0xd8), outIdx: 1n }, fields: { paymentImage: { kind: 'point', bytes: stake.stakePoint } },
  feeLock: { preimage: F, outpoint: { txid: fill(0xd8), outIdx: 2n }, fields: { amountMsat: entryFeeMsat(stakeOf(round), feeBpsForRound(round)), paymentImage: { kind: 'hash', bytes: sha256(F) } } },
  donations: [{ txid: fill(0xd8), outIdx: 3n }, { txid: fill(0xd8), outIdx: 4n, reserve: true }], ...over,
});
export const frontendPk = pointFromScalar(99n);
/** The four ways in: what the player chose, the round, and what the page knows only after the lock. */
export const WAYS = {
  asked: { game: 'rps', choice: { asked: { session: '51'.repeat(32), commit: '52'.repeat(32), stakeSats: 1000 } }, late: {} },
  move: { game: 'rps', choice: { hiding: { move: 2 } }, late: {} },
  pick: { game: 'updown', more: { orderStakeMsat: 500000n, feeBps: 100 }, choice: { chosen: { pick: 1, limitPrice: 60000, orderIndex: 3 } }, playerOrder: 3, late: { orderExpiryMs: 1797753800000n } },
  run: { game: 'tally', choice: {}, late: { joinTick: 40, items: [] } },
};
export const keys = { newKey: async () => ({ pub: fill(0x53), pkcs8Hex: '53', priv: {} }), orderKey: async () => ({ pub: fill(0x54), pkcs8Hex: '54' }) };
