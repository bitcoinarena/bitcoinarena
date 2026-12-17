// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5214 (RULED 2026-12-16, comment 15446): TYPE_CERTIFIED_PRICE_SAMPLE (0x54) and TYPE_CERTIFIED_PRICE_TAPE (0x55) have FRAMES entries,
// both authorities, and which rounds take them stays the round's version (#5109, ruling 14897): a round at 42 and on takes the certified
// sample and tape, a round at 40 or 41 refuses them as no kind of its version. The entries change nothing for 40 and 41 rounds.
// Driven through a seat's own doors: Round.signedBatch (the batch's kind 4 / kind 5 prices, whose committee signatures sign the 0x54 / 0x55
// body) and the /play socket, which reads a frame's first byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  HELD_FIXES_VERSION, HOSTING_VERSION, TWO_ZERO_VERSION, TYPE_CERTIFIED_PRICE_SAMPLE, TYPE_CERTIFIED_PRICE_TAPE,
} from '../../arena-protocol/src/constants.js';
import {
  priceReadingId, priceTapeReadingId, sampleTick, certifiedPriceSampleId, certifiedPriceTapeId,
  encodeCertifiedPriceSample, encodeCertifiedPriceTape, centsToTapeUnits, PRICE_TAPE_LENGTH,
} from '../../arena-protocol/src/price-sample.js';
import { encodeInputBatch, decodeInputBatch, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';
import { assumeAssigned } from './assignment.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const TICK = sampleTick(12);
const PRICES = [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000];   // median 8,298,300

const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => {
  const secret = b32(n + 50);
  return { secret, pubkey: schnorr.getPublicKey(secret) };
}).sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));

// a round of `version` on a seat, its committee the seven above, and one entry joined at `joinTick`
function roundAt(version, joinTick) {
  const r = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const nodes = seats.map((s) => s.pubkey);
  const rid = r.open({
    protocolVersion: version, networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7,
    settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
    blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
    rankNumerator: 3, rankDenominator: 4, nodes,
  });
  assumeAssigned(r, rid, nodes);
  r.pricesRequired = () => true;
  const sessionSk = ed25519.utils.randomSecretKey();
  const entry = {
    roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(sessionSk), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n,
    donationMsat: 0n, joinTick, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33),
    feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  const eid = r.enter(entry, { proof: ed25519.sign(entryProofDigest(entryIdOf(entry)), sessionSk) });
  const send = (b) => r.signedBatch(signedBatchOf(decodeInputBatch(encodeInputBatch({
    roundId: rid, entryId: eid, previousHash: new Uint8Array(32), firstTick: joinTick, ticks: [[0, 0, 0, 0, 0]], liquidations: [], loads: [], ...b,
  })), (id) => ed25519.sign(id, sessionSk)));
  return { rid, send };
}

// THE CERTIFIED SAMPLE (batch kind 4): every seat's reading of TICK, and five seats' signatures over the 0x54 body of exactly that set
function certifiedSampleBatch(rid) {
  const readings = seats.map((s, i) => ({
    key: s.pubkey, priceCents: PRICES[i], signature: schnorr.sign(priceReadingId({ roundId: rid, tick: TICK, priceCents: PRICES[i] }), s.secret),
  }));
  const body = encodeCertifiedPriceSample({ roundId: rid, tick: TICK, readings });
  assert.equal(body[0], TYPE_CERTIFIED_PRICE_SAMPLE);
  const id = certifiedPriceSampleId(body);
  const cert = seats.slice(0, 5).map((s) => [s.pubkey, schnorr.sign(id, s.secret)]);
  return {
    samples: [[TICK, centsToTapeUnits(8298300)]], tapes: [],
    attests: [[TICK, 4, 8298300, readings.map((x) => [x.key, x.priceCents, x.signature]), cert]],
  };
}

// THE CERTIFIED PRE-START TAPE (batch kind 5): every seat's 64-price tape, and five seats' signatures over the 0x55 body
function certifiedTapeBatch(rid) {
  const tapes = seats.map((s, i) => {
    const prices = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + i * 100);
    return { key: s.pubkey, prices, signature: schnorr.sign(priceTapeReadingId({ roundId: rid, tick: 0, prices }), s.secret) };
  });
  const medians = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + 300);
  const body = encodeCertifiedPriceTape({ roundId: rid, tick: 0, tapes });
  assert.equal(body[0], TYPE_CERTIFIED_PRICE_TAPE);
  const id = certifiedPriceTapeId(body);
  const cert = seats.slice(0, 5).map((s) => [s.pubkey, schnorr.sign(id, s.secret)]);
  return {
    samples: [], tapes: [[0, ...medians.map(centsToTapeUnits)]],
    attests: [[0, 5, medians, tapes.map((x) => [x.key, x.prices, x.signature]), cert]],
  };
}

test('#5214 at a seat: a round at 42 takes the certified sample (0x54) and tape (0x55); rounds at 40 and 41 refuse both', () => {
  const s42 = roundAt(HELD_FIXES_VERSION, TICK);
  assert.equal(s42.send(certifiedSampleBatch(s42.rid)), 1, 'protocol 42: the certified sample is taken');
  const t42 = roundAt(HELD_FIXES_VERSION, 0);
  assert.equal(t42.send(certifiedTapeBatch(t42.rid)), 1, 'protocol 42: the certified tape is taken');
  for (const v of [TWO_ZERO_VERSION, HOSTING_VERSION]) {
    const s = roundAt(v, TICK);
    assert.throws(() => s.send(certifiedSampleBatch(s.rid)), /sample at tick 3600 is a certified price .*this round plays protocol 5 medians/,
      `protocol ${v}: a certified sample is no kind of this round's version`);
    const t = roundAt(v, 0);
    assert.throws(() => t.send(certifiedTapeBatch(t.rid)), /tape at tick 0 is a certified price .*this round plays protocol 5 medians/,
      `protocol ${v}: a certified tape is no kind of this round's version`);
  }
});

test('#5214 at /play: a certified sample or tape frame is a known authority, and still not an input', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const sock = new WebSocket(`ws://127.0.0.1:${node.port}/play`);
    sock.binaryType = 'arraybuffer';
    await new Promise((r) => sock.addEventListener('open', r));
    const say = (m) => new Promise((r) => { sock.addEventListener('message', (e) => r(e.data), { once: true }); sock.send(m); });
    const entries = [{ key: b32(3), readingId: b32(4) }];
    for (const frame of [encodeCertifiedPriceSample({ roundId: b32(1), tick: TICK, entries }), encodeCertifiedPriceTape({ roundId: b32(1), tick: 0, entries })]) {
      assert.equal(await say(frame), 'error that frame is not an input this door takes', `0x${frame[0].toString(16)}`);
    }
    sock.close();
  } finally { await node.close(); }
});
