// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { b32, rand, WINNER, GENESIS_HASH, contractFor } from './window-fixture.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { COUNTER_GAME_ID, COUNTER_HASH, CONFIGS } from './cores/counter.js';

/** A round of seven at protocol 42 with one entry, its player's two first marks and the times the peers have for them. */
export function enteredRound(round, clock, marksCame) {
  const start = BigInt(clock.ms + 60000);
  const c = { ...contractFor([round.pubkey, ...[1, 2, 3, 4, 5, 6].map((i) => schnorr.getPublicKey(b32(0x40 + i)))]), gameId: COUNTER_GAME_ID,
    simCoreHash: Buffer.from(COUNTER_HASH, 'hex'), configHash: CONFIGS[0].hash, blockTicks: 120, startDeadlineTicks: 60, stakeMsat: 0n,
    federationId: new Uint8Array(32), protocolVersion: 42, committeeTimeMs: BigInt(clock.ms), entryCloseMs: start - 200n, startTimeMs: start };
  const rid = round.open(c);
  round.recordSignerNodes(rid, c.nodes);
  const session = ed25519.utils.randomSecretKey();
  const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n,
    donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret, vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const eid = round.enter(entry, { proof: ed25519.sign(entryProofDigest(entryId(entry)), session) });
  const marks = [1, 2, 3].map((n) => ({ roundId: rid, entryId: eid, tick: 0, stateHash: b32(n), inputChainHash: GENESIS_HASH, previousHash: NO_PREVIOUS }));
  const signed = marks.map((m) => new Uint8Array(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session))));
  const pair = Buffer.concat(signed.slice(0, 2));
  const decidedFrom = Number(roundEndMs(c)) + 605000;
  const cameAt = marksCame === 'in time' ? Number(start) + 100 : decidedFrom + 600001;   // late: past both windows
  const times = JSON.stringify({ marks: marks.slice(0, 2).map((m) => ({ mark: toHex(checkpointId(m)), block: toHex(b32(9)), seenMs: cameAt })) });

  return { c, rid, eid, signed, pair, times, start, decidedFrom, cameAt };
}
