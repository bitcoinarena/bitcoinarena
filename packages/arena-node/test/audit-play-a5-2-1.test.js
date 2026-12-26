// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { assumeAssigned } from './assignment.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import * as SIGNED from '../../arena-protocol/src/batch.js';
import { GENESIS, decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { priceSampleId, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { receiptsNeeded } from '../../arena-protocol/src/genesis.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const session = ed25519.utils.randomSecretKey();
const peers = [1, 2, 3, 4, 5, 6].map((n) => b32(0x40 + n));
const peerKeys = peers.map((sk) => schnorr.getPublicKey(sk));

function rig() {
  const r = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const nodes = [...peerKeys, r.identity.pubkey];
  const c = {
    networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
    simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
  };
  const rid = r.open(c);
  assumeAssigned(r, rid, nodes);
  // THIS SEAT RUNS THE COMMITTEE'S FEED: a bare price is refused, only an attested one is taken (§11)
  r.pricesRequired = () => true;
  const eid = r.enter({ roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7),
    stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) });
  return { r, rid, eid, need: receiptsNeeded(7) };
}
const words = (n) => Array.from({ length: n }, () => [65536, 0, 0, 0, 0]);
const markOf = (c) => joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), session));
const receiptFrom = (sk, id, ms) => {
  const x = { checkpointId: id, nodePubkey: schnorr.getPublicKey(sk), receivedAtMs: ms };
  return joinSignedReceipt(encodeCheckpointReceipt(x), schnorr.sign(receiptId(x), sk));
};


// audit play r2-1: A HELD BATCH'S ATTESTATIONS ARE RE-VERIFIED ON EVERY RE-SEND.
// round.batch runs checkBatchPrices (every BIP-340 signature of every attestation the batch carries) BEFORE it asks
// whether the batch is already held (`seen`). A held batch's bytes are public (GET /transcript, /replay/transcript) and so is
// its session-key signature (GET /batch-signatures), so anybody can rebuild its signed frame and send it again and again on
// /play: each copy answers "0" (nothing new) and costs the seat's one thread every signature check again.
// Safe: a re-send of a batch the seat already holds has no price checked again (counted, not timed: kanban #7568).
test('audit play r2-1: a re-sent held batch is not price-checked again', () => {
  const { r, rid, eid, need } = rig();
  const { joinSignedBatch } = SIGNED;
  const T = 2400;
  const samples = []; const attests = [];
  for (let t = 0; t < T; t += 300) {
    const cents = 8297193 + t;
    const id = priceSampleId({ roundId: rid, tick: t, priceCents: cents });
    const sigs = peers.map((sk, i) => [peerKeys[i], schnorr.sign(id, sk)]);
    sigs.push([r.identity.pubkey, schnorr.sign(id, r.identity.secret)]);
    samples.push([t, centsToTapeUnits(cents)]); attests.push([t, 0, cents, sigs]);
  }
  const b = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: words(T), liquidations: [], samples, attests };
  const bytes = encodeInputBatch(b);
  const frame = joinSignedBatch(bytes, ed25519.sign(batchId(b), session));
  // every signature of an attestation is looked up here before it is verified (round.js, the ones that stood): a check of the prices is counted by it
  const stood = r.priceSigsStood, has = stood.has.bind(stood);
  let looked = 0;
  stood.has = (k) => { looked++; return has(k); };
  const took = r.signedBatch(frame);
  const first = looked;
  const again = Array.from({ length: 20 }, () => r.signedBatch(frame));
  console.log('  FACTS:', JSON.stringify({ took, again: again[0], bytes: frame.length, attests: attests.length, sigsEach: 7, first, resends: looked - first }));
  assert.equal(took, T);
  assert.deepEqual(again, Array(20).fill(0), 'a re-send brings nothing new');
  assert.ok(first >= attests.length * need, `the first copy's prices are checked, and counted (${first})`);
  assert.equal(looked - first, 0, `20 re-sends of the held batch had ${looked - first} price signatures checked again`);
});
