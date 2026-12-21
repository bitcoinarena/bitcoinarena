// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PLAYED RUN IS PUBLISHED AT THE OTHER SEATS (live 2026-12-21: every PUT /transcript of a played run was answered 409, "0 of 5 postings held in
// time", the run ended VOID). From version 40 a run's hash does not cover its marks' signatures; the relay door hashed the bytes with them.
// The fixture is wf1489-4321a-v40's: one run, one mark, two valid signatures of it at two seats.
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
import { serve } from '../src/server.js';
import { carriesName, publishedNameOf } from '../src/published-transcript.js';
import { postTranscript } from '../src/relay.js';
import { decodeTranscript, encodeTranscript } from '../../arena-protocol/src/transcript.js';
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
  return { a, b, rid, eid, ca: a.canonicalTranscript(rid, eid), cb: b.canonicalTranscript(rid, eid), sig1, sig2, mark };
};


const put = (seat, name, bytes) => fetch(`http://127.0.0.1:${seat.port}/transcript/${name}`, { method: 'PUT', body: bytes });
const forged = (bytes) => { const t = decodeTranscript(bytes); const m = new Uint8Array(t.marks[0]); m[m.length - 1] ^= 1; m[m.length - 40] ^= 1; return encodeTranscript({ ...t, marks: [m] }); };

for (const version of [40, 41, 42]) test(`version ${version}: the door keeps a played run under the name its result gives it, and gives it back`, async () => {
  const { a, ca } = seatsAt(version), seat = await serve(a.db ? a.db : a, { port: 0, plugins: HOSTED });
  try {
    const name = toHex(ca.hash);
    const bad = await put(seat, name, forged(ca.bytes)); await bad.text();
    assert.equal(bad.status, 409, 'bytes with a mark the player did not sign were taken under the run\'s name');
    const r = await put(seat, name, ca.bytes), why = await r.text();
    assert.equal(r.status, 201, `a played run was refused: ${r.status} ${why}`);
    const back = new Uint8Array(await (await fetch(`http://127.0.0.1:${seat.port}/transcript/${name}`)).arrayBuffer());
    assert.equal(toHex(back), toHex(ca.bytes));
  } finally { await seat.close(); }
});

test('two seats with two valid signatures of one mark both count the relay as holding the run; other bytes do not count', async () => {
  const { a, ca, cb } = seatsAt(42), seat = await serve(a.db ? a.db : a, { port: 0, plugins: HOSTED });
  try {
    const name = toHex(ca.hash), of = { protocolVersion: 42, sessionPubkey };
    assert.notEqual(toHex(ca.bytes), toHex(cb.bytes));
    for (const c of [ca, cb]) {
      const got = await postTranscript({ listed: [`http://127.0.0.1:${seat.port}`], announced: [], path: `/transcript/${name}`, bytes: c.bytes, sameBytes: (x, y) => toHex(x) === toHex(y) || carriesName(x, name, of) });
      assert.equal(got.held.length, 1, got.refused.join('; '));
    }
    assert.equal(carriesName(forged(ca.bytes), name, of), false);
    assert.equal(carriesName(cb.bytes, name, of), true);
    assert.equal(carriesName(ca.bytes, name, { protocolVersion: 42, sessionPubkey: null }), false, 'unchecked signatures pass for checked');
  } finally { await seat.close(); }
});

test('below version 40 the name is over the bytes, as before', () => {
  const { ca, cb } = seatsAt(42);
  assert.notEqual(publishedNameOf(ca.bytes, 39), publishedNameOf(cb.bytes, 39));
  assert.equal(publishedNameOf(ca.bytes, 40), publishedNameOf(cb.bytes, 40));
});
