// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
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


// wf1489 n90 fix-bypass (#3868): THE MEMO SKIPS ONLY SIGNATURES THAT STOOD - JUNK IS VERIFIED AGAIN ON EVERY COPY.
// #3868 keeps a refused batch id (an exact copy is refused at once) and every schnorr triple that held (a copy with one byte changed
// re-runs "only its changed checks"). But a signature that did NOT hold is never remembered, and priceAttestationStands checks every
// entry of an attestation (up to MAX_ATTEST_SIGS = 9) before counting it - so an attestation that STANDS on 5 of the committee's
// public signatures can carry 4 junk signatures under committee keys in front of them, each one a full BIP-340 verify that fails.
// A player's own signed frame of ~70 such attestations (the committee's sample signatures are public in any held batch) plus a last
// junk one is refused at its end; the player changes a byte of its junk signatures (any one byte is enough: junk is never in the memo),
// signs the copy with its own session key, and sends it again: new batch id (memo miss), every junk signature verified again - ~270
// schnorr checks a copy. Kinds 0/1 (rounds below protocol 5, the same rig as #3868's own test); a protocol-5 reading list is refused
// at its first bad signature, so there the memo holds.
// Safe (as #3868 states it): re-sending a refused frame with one byte changed costs about what a junk frame of the same size costs.
test('wf1489 n90-fixbypass-attest-1: a refused frame with junk signatures beside good ones is not re-verified on every one-byte copy', () => {
  const { r, rid, eid, need } = rig();
  const { joinSignedBatch } = SIGNED;
  const committeeSks = [...peers, r.identity.secret];
  const committeePks = [...peerKeys, r.identity.pubkey];
  const N = 66;
  const base = [];
  for (let i = 0; i < N; i++) {
    const t = i * 30, cents = 8297193 + i;
    const id = priceSampleId({ roundId: rid, tick: t, priceCents: cents });
    base.push({ t, cents, good: committeeSks.slice(0, need).map((sk, j) => [committeePks[j], schnorr.sign(id, sk)]) });
  }
  let salt = 0;
  const frameOf = () => {
    salt++;
    const samples = [], attests = [];
    for (const x of base) {
      // 4 junk signatures under the committee keys that did not sign (each verified and failing), then the 5 that stand
      const junk = committeePks.slice(need).concat(committeePks.slice(need)).slice(0, 9 - need).map((k, j) => { const s = new Uint8Array(64).fill(7 + j); s[0] = salt & 0xff; s[1] = (salt >> 8) & 0xff; return [k, s]; });
      samples.push([x.t, centsToTapeUnits(x.cents)]); attests.push([x.t, 0, x.cents, [...junk, ...x.good]]);
    }
    const tj = N * 30, cj = 8297193;
    samples.push([tj, centsToTapeUnits(cj)]);
    attests.push([tj, 0, cj, committeePks.map((k) => { const s = new Uint8Array(64).fill(3); s[2] = salt & 0xff; return [k, s]; })]);
    const b = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: words(1), liquidations: [], samples, attests };
    const bytes = encodeInputBatch(b);
    return { frame: joinSignedBatch(bytes, ed25519.sign(batchId(b), session)), bytes };
  };
  const first = frameOf();
  let why = null; try { r.signedBatch(first.frame); } catch (e) { why = e.message; }
  assert.match(String(why), /not attested/, 'setup: the frame is refused at its last attestation');
  const junk = joinSignedBatch(first.bytes, new Uint8Array(64).fill(1));
  // the attacker's copies, made ahead (its own cost): one junk byte changed each, signed again with its own session key
  const copies = Array.from({ length: 23 }, () => frameOf().frame);
  const time = (fs) => { const t0 = performance.now(); for (const f of fs) { try { r.signedBatch(f); } catch { /* refused */ } } return (performance.now() - t0) / fs.length; };
  time(copies.slice(0, 3)); time([junk, junk, junk]);
  const resendMs = time(copies.slice(3)), junkMs = time(Array(20).fill(junk));
  console.log('  FACTS:', JSON.stringify({ why: String(why).slice(0, 80), bytes: first.frame.length, attests: N + 1, junkPerAttest: 9 - need, resendMs: resendMs.toFixed(2), junkMs: junkMs.toFixed(2), ratio: (resendMs / junkMs).toFixed(1) }));
  assert.ok(resendMs < 3 * junkMs + 2, `each one-byte copy of the refused batch held the thread ${resendMs.toFixed(1)} ms, a junk frame of the same size ${junkMs.toFixed(1)} ms`);
});
