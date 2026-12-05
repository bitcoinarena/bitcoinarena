// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4281 (RULED #4434 comment 13145): on a round of version 40 the page's entry names the tab's identity and that identity's consent over
// (round, round key) in its own bytes; below 40 it names none. The bytes round-trip and the consent verifies as a seat's door checks it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryIdentityFor } from '../src/join.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

const curve = { pointX: (s) => schnorr.getPublicKey(s), signSchnorr: (m, s) => schnorr.sign(m, s) };
const seed = new Uint8Array(32).fill(9);
const b32 = (v) => new Uint8Array(32).fill(v);
const player = { roundId: b32(1), pubkey: schnorr.getPublicKey(b32(2)) };

test('#4281: a version-40 entry names the tab identity with a consent the door verifies; below 40 none', () => {
  const got = entryIdentityFor({ protocolVersion: TWO_ZERO_VERSION }, { seed, curve, player });
  assert.deepEqual(got.identityPubkey, schnorr.getPublicKey(identitySecretFor(seed)));
  assert.ok(schnorr.verify(got.identitySig, matchProofId({ roundId: player.roundId, entryId: player.pubkey, identityKey: got.identityPubkey }), got.identityPubkey));
  assert.deepEqual(entryIdentityFor({ protocolVersion: TWO_ZERO_VERSION - 1 }, { seed, curve, player }), {});
  const e = { roundId: player.roundId, playerPubkey: player.pubkey, sessionPubkey: b32(3), stakeCommitment: b32(4), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: b32(5), ...got, bot: true };
  const back = decodeEntryContract(encodeEntryContract(e));
  assert.deepEqual(back.identityPubkey, got.identityPubkey);
  assert.deepEqual(back.identitySig, got.identitySig);
  assert.deepEqual(back.copiedRunRule, b32(5));
  assert.equal(back.bot, true);
  const { identityPubkey, identitySig, ...without } = e;
  assert.equal(decodeEntryContract(encodeEntryContract(without)).identityPubkey, undefined, 'an entry naming none keeps its bytes');
  assert.throws(() => encodeEntryContract({ ...without, identitySig }), /consent without the identity/);
});
