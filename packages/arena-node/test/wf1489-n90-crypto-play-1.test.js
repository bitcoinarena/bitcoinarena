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
import { GENESIS } from '../../arena-protocol/src/transcript.js';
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

test('two seats holding the same receipted marks build one canonical transcript hash, whatever signature each was handed', () => {
  const a = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const b = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const c = contract([...peerKeys, a.identity.pubkey, b.identity.pubkey]);
  const seats = [a, b];
  let rid; let eid;
  for (const s of seats) { rid = s.open(c); assumeAssigned(s, rid, c.nodes); eid = s.enter(entryFor(rid)); }

  const batch = { roundId: rid, entryId: eid, firstTick: 0, previousHash: GENESIS,
    ticks: Array.from({ length: 200 }, (_, i) => [i, 0, 0, 0, 0]), liquidations: [] };
  for (const s of seats) s.batch(encodeInputBatch(batch));

  const mark = { roundId: rid, entryId: eid, tick: 60, stateHash: b32(60), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  const id = checkpointId(mark);
  const sig1 = ed25519.sign(id, session);
  const sig2 = signWithNonce(id, session, 123456789n);
  assert.ok(ed25519.verify(sig1, id, sessionPubkey) && ed25519.verify(sig2, id, sessionPubkey));
  assert.notEqual(toHex(sig1), toHex(sig2));

  // the player hands seat A one signature and seat B the other: both receipt the SAME mark id
  a.checkpoint(joinSigned(encodeCheckpoint(mark), sig1));
  b.checkpoint(joinSigned(encodeCheckpoint(mark), sig2));
  // every seat carries it fully: the five peers, and the two seats' receipts of each other
  for (const s of seats) {
    peers.forEach((p, i) => s.takeReceipt(receiptFrom(p, id, 1000n + BigInt(i))));
    for (const o of seats) if (o !== s) s.takeReceipt(o.ownReceipt(id));
    assert.equal(s.receiptCount(id), 7);
  }
  // and the other seat's copy offered later changes nothing at either (same id: a repeat)
  a.checkpoint(joinSigned(encodeCheckpoint(mark), sig2));
  b.checkpoint(joinSigned(encodeCheckpoint(mark), sig1));

  const ca = a.canonicalTranscript(rid, eid);
  const cb = b.canonicalTranscript(rid, eid);
  assert.equal(ca.marks, 1); assert.equal(cb.marks, 1);
  assert.equal(toHex(ca.hash), toHex(cb.hash),
    'one fully receipted mark chain gave two canonical transcript hashes - the seats sign two different results for one run');
});

// ruling #4400 B (kanban #4321): an honest run (one signature per mark) keeps its bytes; a peer's copy with a lower signature is taken
// through offerMarkCopy (the pull before signing) and not once this seat signed the run.
test('#4400 B: a peer\'s lower copy is taken by offerMarkCopy; a higher one, a forged one, or one after signing is not', () => {
  const a = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const b = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const c = contract([...peerKeys, a.identity.pubkey, b.identity.pubkey]);
  let rid; let eid;
  for (const s of [a, b]) { rid = s.open(c); assumeAssigned(s, rid, c.nodes); eid = s.enter(entryFor(rid)); }
  const batch = { roundId: rid, entryId: eid, firstTick: 0, previousHash: GENESIS,
    ticks: Array.from({ length: 200 }, (_, i) => [i, 0, 0, 0, 0]), liquidations: [] };
  for (const s of [a, b]) s.batch(encodeInputBatch(batch));
  const mark = { roundId: rid, entryId: eid, tick: 60, stateHash: b32(60), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  const id = checkpointId(mark);
  const sig1 = ed25519.sign(id, session), sig2 = signWithNonce(id, session, 987654321n);
  const lo = toHex(sig1) < toHex(sig2) ? sig1 : sig2, hi = lo === sig1 ? sig2 : sig1;
  a.checkpoint(joinSigned(encodeCheckpoint(mark), hi));
  const held = (r) => toHex(r.checkpoints(rid, eid).bytes);
  const before = held(a);
  assert.equal(a.offerMarkCopy(joinSigned(encodeCheckpoint(mark), hi)), false, 'the same copy changes nothing');
  const forged = new Uint8Array(lo); forged[5] ^= 1;
  assert.equal(a.offerMarkCopy(joinSigned(encodeCheckpoint(mark), forged)), false, 'a copy that does not verify is not taken');
  assert.equal(held(a), before);
  assert.equal(a.offerMarkCopy(joinSigned(encodeCheckpoint(mark), lo)), true, 'the lower valid copy is taken');
  b.checkpoint(joinSigned(encodeCheckpoint(mark), lo));
  assert.equal(held(a), held(b), 'both seats hold the one lowest copy');
});
