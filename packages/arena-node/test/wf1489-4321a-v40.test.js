// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-crypto-play-1: ONE MARK, TWO SIGNATURES, TWO CANONICAL TRANSCRIPTS.
//
// Ed25519 lets the signer make as many valid signatures over one message as it likes (any nonce r). A checkpoint's id is
// taken over its body only, so every seat receipts "the same mark" whichever signature it was handed - but the canonical
// transcript carries each mark WITH the signature bytes the seat happened to store, and transcriptHash covers them.
// A player who hands the same mark signed twice (sig1 to some seats, sig2 to the others) makes seats that hold one
// identical, fully receipted chain produce different transcript hashes - different result ids, no threshold, a VOID
// the player chose (the same shape kanban #2446 closed for the version byte, by keeping one canonical record).
//
// SAFE: two seats that hold the same receipted marks (same checkpoint ids) build the same canonical transcript hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeAssigned } from './assignment.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS, transcriptHashFor, transcriptHashCoversIds } from '../../arena-protocol/src/transcript.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const session = ed25519.utils.randomSecretKey();
const sessionPubkey = ed25519.getPublicKey(session);
const peers = Array.from({ length: 5 }, () => ed25519.utils.randomSecretKey());
const peerKeys = peers.map((k) => schnorr.getPublicKey(k));

const contract = (nodes) => ({
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes,
});
const entryFor = (rid) => ({
  roundId: rid, playerPubkey: b32(5), sessionPubkey,
  stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});
const receiptFrom = (secret, id, ms) => {
  const r = { checkpointId: id, nodePubkey: schnorr.getPublicKey(secret), receivedAtMs: ms };
  return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret));
};

// A SECOND VALID ED25519 SIGNATURE over the same message by the same key: the signer's own choice of nonce.
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const le = (b) => { let x = 0n; for (let i = b.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[i]); return x; };
const leBytes = (x) => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
function signWithNonce(msg, secret, r) {
  const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(secret);
  const R = ed25519.Point.BASE.multiply(r).toBytes();
  const k = le(sha512(Uint8Array.from([...R, ...pointBytes, ...msg]))) % L;
  const S = (r + k * scalar) % L;
  return Uint8Array.from([...R, ...leBytes(S)]);
}


// kanban #4321, ruling #4400 A: FROM VERSION 40 THE TRANSCRIPT HASH IS OVER THE MARKS' BODIES. Two seats that each hold only the copy they were
// handed (the peers' copies never reach them, the residual of B) still build one canonical transcript hash; below 40 the hash is as before.
const seatsAt = (protocolVersion) => {
  const a = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const b = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const c = { ...contract([...peerKeys, a.identity.pubkey, b.identity.pubkey]), ...(protocolVersion ? { protocolVersion } : {}) };
  let rid; let eid;
  for (const s of [a, b]) { rid = s.open(c); assumeAssigned(s, rid, c.nodes); const e = { ...entryFor(rid), ...(protocolVersion ? { feeMsat: 10000n } : {}) }; eid = s.enter(e, { proof: ed25519.sign(entryProofDigest(entryIdOf(e)), session) }); }
  const batch = { roundId: rid, entryId: eid, firstTick: 0, previousHash: GENESIS, ticks: Array.from({ length: 200 }, (_, i) => [i, 0, 0, 0, 0]), liquidations: [] };
  for (const s of [a, b]) s.batch(encodeInputBatch(batch));
  const mark = { roundId: rid, entryId: eid, tick: 60, stateHash: b32(60), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  const id = checkpointId(mark);
  const sig1 = ed25519.sign(id, session), sig2 = signWithNonce(id, session, 987654321n);
  a.checkpoint(joinSigned(encodeCheckpoint(mark), sig1));
  b.checkpoint(joinSigned(encodeCheckpoint(mark), sig2));
  for (const s of [a, b]) {
    peers.forEach((p, i) => s.takeReceipt(receiptFrom(p, id, 1000n + BigInt(i))));
    for (const o of [a, b]) if (o !== s) s.takeReceipt(o.ownReceipt(id));
  }
  return { ca: a.canonicalTranscript(rid, eid), cb: b.canonicalTranscript(rid, eid), sig1, sig2, mark };
};

test('#4400 A: at version 40 two seats holding different signatures of one mark build one canonical transcript hash', () => {
  const { ca, cb } = seatsAt(TWO_ZERO_VERSION);
  assert.equal(toHex(ca.hash), toHex(cb.hash), 'a version-40 run split its transcript hash over the signatures the seats hold');
});

test('#4400 A: the hash over bodies is version 40\'s only; below it the bytes held are hashed as before', () => {
  assert.equal(transcriptHashCoversIds(39), false); assert.equal(transcriptHashCoversIds(40), true); assert.equal(transcriptHashCoversIds(41), true);
  const { mark, sig1, sig2 } = seatsAt(TWO_ZERO_VERSION);
  const t = (sig) => ({ roundId: mark.roundId, entryId: mark.entryId, batches: [], marks: [joinSigned(encodeCheckpoint(mark), sig)] });
  assert.equal(toHex(transcriptHashFor(t(sig1), 40)), toHex(transcriptHashFor(t(sig2), 40)));
  assert.notEqual(toHex(transcriptHashFor(t(sig1), 39)), toHex(transcriptHashFor(t(sig2), 39)));
});
