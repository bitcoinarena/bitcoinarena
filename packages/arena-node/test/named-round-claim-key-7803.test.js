// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7803: a paying round that locks to named seats has no claim key, so an entry names none there (32 zero bytes). The door refuses any
// other value; an entry the round already holds, here or at a peer, stays; every other round takes what it took before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { claimKeyRefFor } from '../tools/entry-locks.mjs';
import { UPDOWN } from './plugins/updown/index.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { entryFeeBpsOf, entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NAMED = {
  networkId: NETWORK_ID_REGTEST, protocolVersion: 40, marketKind: 'pool', gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), blockTicks: 0,
  censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 1900, publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 900, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 10_000_000n, bondMinSats: 100000n, exposureReference: 12451840, corridorHalfWidth: 3014656,
  spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], startTimeMs: 60500n, entryCloseMs: 900000n,
};
const ATTESTED = { ...NAMED, networkId: NETWORK_ID_TESTNET4 };   // no NAMED_CLAIM_HEIGHT there
const FREE = { ...NAMED, stakeMsat: 0n };

const seat = (contract) => {
  const round = new Round(openStore(':memory:'), () => 1000, { plugins: [UPDOWN.registration] });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(contract), encodeRoundContract(contract));
  return round;
};
const entryOf = (contract, ref) => {
  const session = ed25519.utils.randomSecretKey(), paid = contract.stakeMsat > 0n;
  const none = { txid: b32(0), outIdx: 0n };
  const entry = { roundId: roundId(contract), playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: contract.stakeMsat,
    feeMsat: entryFeeMsat(contract.stakeMsat, entryFeeBpsOf(UPDOWN.registration.manifest)), donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33),
    feePreimage: b32(0), stakeLockOutpoint: paid ? { txid: b32(8), outIdx: 0n } : none, feeLockOutpoint: paid ? { txid: b32(8), outIdx: 1n } : none, claimKeyAttestationRef: ref, pick: 0 };
  return { entry, proof: ed25519.sign(entryProofDigest(entryId(entry)), session) };
};
const REFUSED = /claimKeyAttestationRef must be 32 zero bytes/;

test('a named round refuses a claim key at the door, also with its stake lock held, and takes zeros', () => {
  const round = seat(NAMED);
  const { entry, proof } = entryOf(NAMED, new Uint8Array(32).fill(1, 31));
  assert.throws(() => round.enter(entry, { proof }), REFUSED);
  assert.throws(() => round.enter(entry, { proof, stakeLockHeld: true }), REFUSED);
  assert.equal(round.entry(entryId(entry)), null);
  const zeros = entryOf(NAMED, b32(0));
  assert.deepEqual(round.enter(zeros.entry, { proof: zeros.proof }), entryId(zeros.entry));
});

test('an entry a named round already accepted is still taken from a peer, and again at the door', () => {
  const { entry, proof } = entryOf(NAMED, b32(0x9a)), id = entryId(entry);
  const relayed = seat(NAMED);
  assert.deepEqual(relayed.enter(entry, { proof, accepted: true }), id);
  assert.deepEqual(relayed.enter(entry, { proof }), id, 'the same entry posted again');
  assert.deepEqual(seat(NAMED).importEntry(encodeEntryContract(entry), toHex(id), { proof }), id);
});

for (const [what, contract] of [['an attested round', ATTESTED], ['a free round', FREE]])
  test(`${what} takes an entry that names a claim key, as before`, () => {
    const { entry, proof } = entryOf(contract, b32(0x9a));
    assert.deepEqual(seat(contract).enter(entry, { proof }), entryId(entry));
  });

test('a bot writes zeros in a named round and the attested key elsewhere', () => {
  assert.deepEqual(claimKeyRefFor(NAMED, b32(0x9a)), b32(0));
  assert.deepEqual(claimKeyRefFor(ATTESTED, b32(0x9a)), b32(0x9a));
});
