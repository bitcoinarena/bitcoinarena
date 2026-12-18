// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3864 (audit #1489 r30-attest-1; RULED 2026-11-28, comment 11911):
// Protocol-5 batches let a player choose any threshold-sized subset of committee readings per tick,
// steering the median across the honest spread (measured: full median 8,298,300; 5-lowest 8,297,900
// and 5-highest 8,298,800 both accepted for tick 3600).
// From CERTIFIED_SAMPLE_VERSION (protocol 39), each tick has ONE committee-certified sample:
// - leader is rank k mod n; builds from all readings it holds at SERVE_AFTER_MS
// - seats countersign only if every reading verifies, none it holds is missing, and it signed no other for t
// - silent leader is passed over after CERT_LEADER_WAIT_MS by the next rank
// - signing two different samples for one tick yields a verifiable slash proof (TWO_CERTIFIED_SAMPLES)
// - batches carry kind 4 (certified sample) / kind 5 (certified tape); kind 2/3 refused on >= 39
// - rounds of protocol 5..38 keep the documented subset rule byte for byte.
// ON 2.0 (kanban #5109, RULED 2026-12-14 comment 14897): the rule is 2.0's protocol 42 (HELD_FIXES_VERSION); a 1.9 round at 39 served by a 2.0
// seat runs it exactly as on 1.9; rounds at 40 and 41 (live on the 2.0 line before it) keep today's subset rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  CERTIFIED_SAMPLE_VERSION, certifiesPrices, speaksVersion, SUPPORTED_PROTOCOL_VERSIONS, HELD_FIXES_VERSION, HOSTING_VERSION, TWO_ZERO_VERSION,
} from '../../arena-protocol/src/constants.js';
import {
  priceReadingId, priceTapeReadingId, sampleTick, sampleIndexForTick, sampleLeaderIndex,
  certifiedPriceSampleId, certifiedPriceTapeId, certifiedPriceSampleStands, certifiedPriceTapeStands,
  findCertifiedSampleEquivocation, checkBatchPrices, centsToTapeUnits, PRICE_TAPE_LENGTH,
} from '../../arena-protocol/src/price-sample.js';
import { encodeInputBatch, decodeInputBatch, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { decodeRoundContract, encodeRoundContract, encodeEntryContract, roundId as roundIdOf, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { frontOfRun, FRONT } from '../../arena-protocol/src/round-result.js';
import {
  TWO_CERTIFIED_SAMPLES, twoCertifiedSamplesProof, slashHoldsOnTwoCertifiedSamples, lockSetSlashDistribution,
} from '../../arena-protocol/src/slash.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';   // kanban #5109: a 41/42 round's entry
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { PriceFeed, SERVE_AFTER_MS, CERT_LEADER_WAIT_MS } from '../src/price-feed.js';
import { Client } from '../../arena-client/src/client.js';
import { HOSTED } from './plugins/hosted.js';
import { assumeAssigned } from './assignment.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const TICK = sampleTick(12); // 3600
// Seven readings for tick 3600:
// sorted: [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000]
// - full 7 median: 8,298,300
// - 5 lowest median: 8,297,900
// - 5 highest median: 8,298,800
const MEASURED_PRICES = [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000];
const verify = (sig, msg, pk) => schnorr.verify(sig, msg, pk);

function makeSeats() {
  return [1, 2, 3, 4, 5, 6, 7].map((n) => {
    const secret = b32(n + 50);
    return { secret, pubkey: schnorr.getPublicKey(secret) };
  }).sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));
}

function makeContract(seats, version) {
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({
    ...base,
    protocolVersion: version,
    nodes: seats.map((k) => k.pubkey),
    committeeTimeMs: BigInt(START - 60000),
    startTimeMs: BigInt(START),
    entryCloseMs: BigInt(START + 300000),
    stakeMsat: 0n,
  });
  const contract = decodeRoundContract(bytes);
  return { bytes, contract, roundId: roundIdOf(contract) };
}

function signReading(roundId, tick, seat, priceCents) {
  const id = priceReadingId({ roundId, tick, priceCents });
  return { key: seat.pubkey, priceCents, signature: schnorr.sign(id, seat.secret) };
}

function makeBatch({ roundId, entryId, tick, priceCents, kind, readings, certSigs, tape = null }) {
  const attest = kind === 4
    ? [tick, 4, priceCents, readings.map((r) => [r.key, r.priceCents, r.signature]), certSigs.map((s) => [s.key, s.signature])]
    : [tick, 2, priceCents, readings.map((r) => [r.key, r.priceCents, r.signature])];
  const attests = [attest];
  const tapes = [];
  if (tape) {
    tapes.push([tick, ...tape.prices.map(centsToTapeUnits)]);
    attests.push(tape.kind === 5
      ? [tick, 5, tape.prices, tape.readings.map((r) => [r.key, r.prices, r.signature]), tape.certSigs.map((s) => [s.key, s.signature])]
      : [tick, 3, tape.prices, tape.readings.map((r) => [r.key, r.prices, r.signature])]);
  }
  const b = {
    roundId,
    entryId,
    previousHash: new Uint8Array(32),
    firstTick: tick,
    ticks: [[0, 0, 0, 0, 0]],
    liquidations: [],
    loads: [],
    samples: [[tick, centsToTapeUnits(priceCents)]],
    tapes,
    attests,
  };
  return decodeInputBatch(encodeInputBatch(b));
}

function network({ readings, now, dbs = null, version = CERTIFIED_SAMPLE_VERSION, down = new Set(), certLeaderWaitMs = CERT_LEADER_WAIT_MS }) {
  const keys = makeSeats();
  const { bytes, contract, roundId: rid } = makeContract(keys, version);
  const seats = [];
  const posts = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (down.has(i)) throw new Error('that seat is down');
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    let got;
    if (q) got = seats[i].list(q[1], 0, q[2].split(',').map(Number));
    else {
      const door = /^seat\d\/(price-sign|price-attested|price-reading|price-cert-sign|price-cert)$/.exec(url)[1];
      posts.push({ to: i, door });
      const body = JSON.parse(o.body);
      if (door === 'price-sign') got = seats[i].sign(body);
      else if (door === 'price-attested') got = seats[i].hold(body);
      else if (door === 'price-reading') got = seats[i].reading(body);
      else if (door === 'price-cert-sign') got = seats[i].countersign(body);
      else got = seats[i].holdCertified(body);
    }
    return { ok: got.ok !== false, status: got.ok === false ? (got.status || 409) : 200, json: async () => got };
  };
  const make = (i, round) => new PriceFeed(round, {
    priceRound: () => true,
    readPrice: async () => readings[i](),
    now,
    fetcher,
    certLeaderWaitMs,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`),
  });
  keys.forEach((k, i) => {
    seats.push(make(i, {
      identity: k,
      get pubkey() { return k.pubkey; },
      get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }],
      ...(dbs ? { db: dbs[i] } : {}),
    }));
  });
  return { seats, rid, rh: toHex(rid), keys, contract, committee: keys.map((k) => k.pubkey), posts, bytes };
}

function openRoundRig(seats, version, joinTick = 0) {
  const r = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const nodes = seats.map((s) => s.pubkey);
  const c = {
    protocolVersion: version,
    networkId: b32(0x4e),
    configHash: TRUCK_V3_CONFIG_HASH,
    censusConfirmations: 6,
    gameVerifySlots: 7,
    settlementSlots: 7,
    gameId: NEXTBLOCK_GAME_ID,
    simCoreHash: TRUCK_CORE_HASH,
    startTimeMs: 60500n,
    entryCloseMs: 2000n,
    objectionWindowMs: 600000n,
    custody: 'FEDERATION',
    slashMinimumServed: 20,
    slashRemainder: 'SPLIT',
    federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000,
    censusRoot: b32(2),
    committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash',
    stakeMsat: 0n,
    bondMinSats: 50000n,
    blockTicks: BLOCK_TICKS,
    exposureReference: 1000,
    corridorHalfWidth: 40,
    spawnFreeRadius: 20,
    timeFloor: 30,
    timeCeil: 150,
    minScore: 1,
    rankNumerator: 3,
    rankDenominator: 4,
    nodes,
  };
  const rid = r.open(c);
  assumeAssigned(r, rid, nodes);
  r.pricesRequired = () => true;
  const sessionSk = ed25519.utils.randomSecretKey();
  const entry = {
    roundId: rid,
    playerPubkey: b32(5),
    sessionPubkey: ed25519.getPublicKey(sessionSk),
    stakeCommitment: b32(7),
    stakeMsat: 0n,
    feeMsat: 0n,
    donationMsat: 0n,
    joinTick,
    worldSecret: b32(0x5e),
    vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33),
    feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    claimKeyAttestationRef: new Uint8Array(32),
  };
  // a round of 40+ takes an entry only with its session key's entry proof (kanban #3824, 2.0); a 39 round reads none
  const eid = r.enter(entry, { proof: ed25519.sign(entryProofDigest(entryIdOf(entry)), sessionSk) });
  return { r, rid, eid, sessionSk, signSession: (id) => ed25519.sign(id, sessionSk) };
}

test('protocol version gate: CERTIFIED_SAMPLE_VERSION is spoken and gated strictly by the round version', () => {
  assert.equal(CERTIFIED_SAMPLE_VERSION, 39);
  assert.equal(speaksVersion(CERTIFIED_SAMPLE_VERSION), true);
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(CERTIFIED_SAMPLE_VERSION));
  assert.equal(certifiesPrices({ protocolVersion: 5 }), false);
  assert.equal(certifiesPrices({ protocolVersion: 38 }), false);
  assert.equal(certifiesPrices({ protocolVersion: 39 }), true);
  assert.equal(certifiesPrices(null), false);
  // #5109: 40 and 41 keep today's rule; 2.0's 42 runs it, spoken here
  assert.equal(HELD_FIXES_VERSION, 42);
  assert.equal(speaksVersion(HELD_FIXES_VERSION), true);
  assert.equal(certifiesPrices({ protocolVersion: TWO_ZERO_VERSION }), false);
  assert.equal(certifiesPrices({ protocolVersion: HOSTING_VERSION }), false);
  assert.equal(certifiesPrices({ protocolVersion: HELD_FIXES_VERSION }), true);
  assert.equal(certifiesPrices(43), true);
  assert.equal(TICK, 3600);
  assert.equal(sampleIndexForTick(3600), 12);
  assert.equal(sampleLeaderIndex(12, 7, 0), 5);
  assert.equal(sampleLeaderIndex(12, 7, 1), 6);
  assert.equal(sampleLeaderIndex(12, 7, 2), 0);
});

test('wf1489-r30-attest-1-3864: on protocol 39, five-lowest and five-highest batches are refused; only the certified sample (8,298,300) is accepted', () => {
  const seats = makeSeats();
  const committee = seats.map((s) => s.pubkey);
  const { roundId, bytes: contractBytes } = makeContract(seats, CERTIFIED_SAMPLE_VERSION);
  const entryId = b32(2);
  const all7 = seats.map((s, i) => signReading(roundId, TICK, s, MEASURED_PRICES[i]));
  const lowest5 = all7.slice(0, 5);   // median 8,297,900
  const highest5 = all7.slice(2, 7);  // median 8,298,800

  // 1. Player-assembled kind-2 batches (5 lowest, 5 highest, and even all 7) are all REFUSED on protocol 39
  const lowBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8297900, kind: 2, readings: lowest5 });
  const highBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298800, kind: 2, readings: highest5 });
  const all7Kind2 = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 2, readings: all7 });
  for (const [label, batch] of [['5-lowest', lowBatch], ['5-highest', highBatch], ['all-7 kind-2', all7Kind2]]) {
    const r = checkBatchPrices({ batch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true });
    assert.equal(r.ok, false, `${label} must be refused on protocol 39`);
  }

  // 2. Committee certifies the full 7-reading sample (median 8,298,300)
  const certId = certifiedPriceSampleId({ roundId, tick: TICK, readings: all7 });
  const certSigs = seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(certId, s.secret) }));
  const certBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs });
  const ok = checkBatchPrices({ batch: certBatch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true });
  assert.deepEqual(ok, { ok: true, attested: 1 });

  // 3. frontOfRun reads kind-4 certified samples
  assert.deepEqual(frontOfRun([certBatch]), { front: FRONT.FLAT, frontOpenCents: 8298300, frontCloseCents: 8298300, frontMode: 1 });

  // 4. Tampering: dropping 2 readings while reusing the 7-reading certSigs fails; wrong stated median fails; < 5 certSigs fails
  const dropped = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8297900, kind: 4, readings: lowest5, certSigs });
  assert.equal(checkBatchPrices({ batch: dropped, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true }).ok, false);
  const liedMedian = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8297900, kind: 4, readings: all7, certSigs });
  assert.equal(checkBatchPrices({ batch: liedMedian, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true }).ok, false);
  const shortCert = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs: certSigs.slice(0, 4) });
  assert.equal(checkBatchPrices({ batch: shortCert, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true }).ok, false);

  // 5. Through Round.batch() (seat intake) on a protocol-39 round: kind-2 refused, kind-4 accepted
  const rig39 = openRoundRig(seats, CERTIFIED_SAMPLE_VERSION, TICK);
  const all7Rig = seats.map((s, i) => signReading(rig39.rid, TICK, s, MEASURED_PRICES[i]));
  const rigCertId = certifiedPriceSampleId({ roundId: rig39.rid, tick: TICK, readings: all7Rig });
  const rigCertSigs = seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(rigCertId, s.secret) }));
  assert.throws(() => rig39.r.signedBatch(signedBatchOf(makeBatch({ roundId: rig39.rid, entryId: rig39.eid, tick: TICK, priceCents: 8297900, kind: 2, readings: all7Rig.slice(0, 5) }), rig39.signSession)), /certified/i);
  assert.throws(() => rig39.r.signedBatch(signedBatchOf(makeBatch({ roundId: rig39.rid, entryId: rig39.eid, tick: TICK, priceCents: 8298800, kind: 2, readings: all7Rig.slice(2, 7) }), rig39.signSession)), /certified/i);
  const taken = rig39.r.signedBatch(signedBatchOf(makeBatch({ roundId: rig39.rid, entryId: rig39.eid, tick: TICK, priceCents: 8298300, kind: 4, readings: all7Rig, certSigs: rigCertSigs }), rig39.signSession));
  assert.equal(taken, 1);

  // 6. Certified tape (kind 5) accepted, player-assembled kind 3 refused on protocol 39
  const tapeReadings = seats.map((s, i) => {
    const prices = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + i * 100);
    return { key: s.pubkey, prices, signature: schnorr.sign(priceTapeReadingId({ roundId, tick: TICK, prices }), s.secret) };
  });
  const tapeMedians = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + 300);
  const tapeCertId = certifiedPriceTapeId({ roundId, tick: TICK, tapes: tapeReadings });
  const tapeCertSigs = seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(tapeCertId, s.secret) }));
  const kind3Batch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs, tape: { kind: 3, prices: tapeMedians, readings: tapeReadings } });
  assert.equal(checkBatchPrices({ batch: kind3Batch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true }).ok, false);
  const kind5Batch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs, tape: { kind: 5, prices: tapeMedians, readings: tapeReadings, certSigs: tapeCertSigs } });
  assert.deepEqual(checkBatchPrices({ batch: kind5Batch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: true }), { ok: true, attested: 2 });
});

test('a seat refuses to countersign a set missing a reading it holds, and countersigns the full set', async () => {
  const k = 12; // tick 3600, primary leader = 12 % 7 = 5
  const moment = START + (k - 1) * 5000;
  let t = moment + 300;
  const net = network({ readings: MEASURED_PRICES.map((p) => () => p), now: () => t });
  // All 7 seats read and broadcast their readings
  for (const s of net.seats) await s.beat();
  // Leader (seat 5) tries to drop seats 5 and 6's readings (asking to countersign only the 5 lowest)
  t = moment + SERVE_AFTER_MS;
  const leader = net.keys[5];
  const subset5 = net.keys.slice(0, 5).map((s, i) => ({
    key: toHex(s.pubkey),
    priceCents: MEASURED_PRICES[i],
    signature: toHex(schnorr.sign(priceReadingId({ roundId: net.rid, tick: TICK, priceCents: MEASURED_PRICES[i] }), s.secret)),
  }));
  const badId = certifiedPriceSampleId({ roundId: net.rid, tick: TICK, readings: subset5 });
  const badAsk = {
    round: net.rh,
    kind: 'sample',
    k,
    attempt: 0,
    readings: subset5,
    leaderSig: toHex(schnorr.sign(badId, leader.secret)),
  };
  for (const seatIdx of [0, 1, 2, 3, 4, 6]) {
    const res = net.seats[seatIdx].countersign(badAsk);
    assert.equal(res.ok, false, `seat ${seatIdx} must refuse a set missing readings it holds`);
    assert.match(res.why, /missing/i);
  }
  // Honest beat at SERVE_AFTER_MS: leader builds from ALL 7 readings, every seat countersigns, certified sample is 8,298,300
  const led = await net.seats[5].leadCertifiedSample(net.rid, k, { attempt: 0 });
  assert.equal(led.ok, true, led.why);
  assert.equal(led.priceCents, 8298300);
  assert.equal(led.readings.length, 7);
  assert.ok(led.sigs.length >= 5);
  for (const s of net.seats) {
    const served = s.list(net.rh).samples;
    assert.equal(served.length, 1);
    assert.equal(served[0].priceCents, 8298300);
    assert.equal(served[0].readings.length, 7);
    assert.ok(served[0].certSigs.length >= 5);
    const check = certifiedPriceSampleStands({
      roundId: net.rid, tick: served[0].tick, readings: served[0].readings, sigs: served[0].certSigs,
      committee: net.committee, threshold: 5, verify,
    });
    assert.equal(check.ok, true, check.why);
    assert.equal(check.priceCents, 8298300);
  }
});

test('a silent leader is passed over after CERT_LEADER_WAIT_MS and the next rank produces the tick\'s certified sample', async () => {
  const k = 12; // tick 3600, primary leader = 5, next rank = 6
  const moment = START + (k - 1) * 5000;
  let t = moment + 300;
  const down = new Set([5]); // primary leader (rank 5) is silent/down
  const net = network({ readings: MEASURED_PRICES.map((p) => () => p), now: () => t, down });
  // Live seats [0,1,2,3,4,6] read and broadcast their 6 readings
  for (const i of [0, 1, 2, 3, 4, 6]) await net.seats[i].beat();
  // At SERVE_AFTER_MS: leader 5 is silent, no certified sample yet, and rank 6 cannot pre-empt before CERT_LEADER_WAIT_MS
  t = moment + SERVE_AFTER_MS;
  for (const i of [0, 1, 2, 3, 4, 6]) await net.seats[i].beat();
  assert.equal(net.seats[0].list(net.rh).samples.length, 0, 'not yet passed over before CERT_LEADER_WAIT_MS');
  // At SERVE_AFTER_MS + CERT_LEADER_WAIT_MS: rank 6 (next rank) takes over and certifies the sample
  t = moment + SERVE_AFTER_MS + CERT_LEADER_WAIT_MS;
  for (const i of [0, 1, 2, 3, 4, 6]) await net.seats[i].beat();
  // Live readings are indices [0,1,2,3,4,6] -> [8297700, 8297800, 8297900, 8298300, 8298800, 8299000] -> lower-middle of 6 = 8297900
  for (const i of [0, 1, 2, 3, 4, 6]) {
    const served = net.seats[i].list(net.rh).samples;
    assert.equal(served.length, 1, `seat ${i} should hold the passed-over certified sample`);
    assert.equal(served[0].tick, TICK);
    assert.equal(served[0].readings.length, 6);
    assert.equal(served[0].priceCents, 8297900);
    assert.ok(served[0].certSigs.length >= 5);
    assert.equal(certifiedPriceSampleStands({
      roundId: net.rid, tick: TICK, readings: served[0].readings, sigs: served[0].certSigs,
      committee: net.committee, threshold: 5, verify,
    }).ok, true);
  }
});

test('two certificates for one tick prove the double signer and hold as a slash proof', () => {
  const seats = makeSeats();
  const committee = seats.map((s) => s.pubkey);
  const { roundId } = makeContract(seats, CERTIFIED_SAMPLE_VERSION);
  const all7 = seats.map((s, i) => signReading(roundId, TICK, s, MEASURED_PRICES[i]));
  const lowest5 = all7.slice(0, 5);
  const highest5 = all7.slice(2, 7);

  // Two conflicting 5-of-7 certificates for tick 3600 (seats 0..4 sign lowest5; seats 2..6 sign highest5 -> seats 2, 3, 4 double-signed!)
  const idA = certifiedPriceSampleId({ roundId, tick: TICK, readings: lowest5 });
  const idB = certifiedPriceSampleId({ roundId, tick: TICK, readings: highest5 });
  const certA = { roundId, tick: TICK, readings: lowest5, sigs: seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(idA, s.secret) })) };
  const certB = { roundId, tick: TICK, readings: highest5, sigs: seats.slice(2, 7).map((s) => ({ key: s.pubkey, signature: schnorr.sign(idB, s.secret) })) };

  const eq = findCertifiedSampleEquivocation(certA, certB, { verify });
  assert.equal(eq.ok, true, eq.why);
  const offenderKeys = eq.offenders.map((o) => toHex(o.key)).sort();
  assert.deepEqual(offenderKeys, seats.slice(2, 5).map((s) => toHex(s.pubkey)).sort());

  // Build and verify the slash proof for the first double signer
  const off = eq.offenders[0];
  const bondTxid = b32(77);
  const bondVout = 1;
  const advert = { nodePubkey: off.key, bondTxid, bondVout };
  const proof = twoCertifiedSamplesProof({ nodePubkey: off.key, a: off.a, b: off.b, bondTxid, bondVout });
  const verdict = slashHoldsOnTwoCertifiedSamples({ proof, signedSamples: [off.a, off.b], advert, committee, verify });
  assert.equal(verdict.slashed, true, verdict.why);
  assert.equal(verdict.offence, TWO_CERTIFIED_SAMPLES);
  assert.equal(verdict.tick, TICK);
  assert.equal(verdict.toReserves, true);
  assert.equal(lockSetSlashDistribution({ bondSats: 50000n }).toReserves, 50000n);

  // Retransmission (same sample signed twice) is NOT an offence
  const dupVerdict = slashHoldsOnTwoCertifiedSamples({ proof, signedSamples: [off.a, off.a], advert, committee, verify });
  assert.equal(dupVerdict.slashed, false);
  assert.match(dupVerdict.why, /same sample/i);
});

test('an old-version protocol-5 round (versions 5 and 38; on 2.0 also 40 and 41) behaves identically to before', () => {
  const seats = makeSeats();
  const committee = seats.map((s) => s.pubkey);
  const entryId = b32(2);
  for (const oldVersion of [5, 38, TWO_ZERO_VERSION, HOSTING_VERSION]) {   // #5109: 40 and 41 as 5..38
    const { roundId, contract } = makeContract(seats, oldVersion);
    assert.equal(certifiesPrices(contract), false);
    const all7 = seats.map((s, i) => signReading(roundId, TICK, s, MEASURED_PRICES[i]));
    const lowBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8297900, kind: 2, readings: all7.slice(0, 5) });
    const highBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298800, kind: 2, readings: all7.slice(2, 7) });
    assert.deepEqual(checkBatchPrices({ batch: lowBatch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: certifiesPrices(contract) }), { ok: true, attested: 1 });
    assert.deepEqual(checkBatchPrices({ batch: highBatch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: certifiesPrices(contract) }), { ok: true, attested: 1 });
    // Kind 4 is refused on old-version rounds
    const certId = certifiedPriceSampleId({ roundId, tick: TICK, readings: all7 });
    const certSigs = seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(certId, s.secret) }));
    const certBatch = makeBatch({ roundId, entryId, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs });
    assert.equal(checkBatchPrices({ batch: certBatch, roundId, committee, threshold: 5, verify, require: true, median: true, certified: certifiesPrices(contract) }).ok, false);
  }
});

test('Client builds kind-4 certified sample and kind-5 certified tape batches accepted by a protocol-39 seat', async () => {
  const seats = makeSeats();
  const { r: round, rid: roundId, eid, signSession } = openRoundRig(seats, CERTIFIED_SAMPLE_VERSION, 0);

  // Build certified sample at tick 0 and certified tape at tick 0
  const r0 = seats.map((s, i) => signReading(roundId, 0, s, MEASURED_PRICES[i]));
  const c0Id = certifiedPriceSampleId({ roundId, tick: 0, readings: r0 });
  const c0Sigs = seats.slice(0, 5).map((s) => [s.pubkey, schnorr.sign(c0Id, s.secret)]);
  const tReadings = seats.map((s, i) => {
    const prices = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + i * 100);
    return { key: s.pubkey, prices, signature: schnorr.sign(priceTapeReadingId({ roundId, tick: 0, prices }), s.secret) };
  });
  const tMedians = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8290000 + j * 10 + 300);
  const tId = certifiedPriceTapeId({ roundId, tick: 0, tapes: tReadings });
  const tSigs = seats.slice(0, 5).map((s) => [s.pubkey, schnorr.sign(tId, s.secret)]);

  const sent = [];
  const client = new Client({ sign: signSession });
  client.send = async (bytes) => {
    sent.push(bytes);
    const stored = round.signedBatch(bytes);
    return String(stored);
  };
  client.where = { roundId, entryId: eid };
  client.maxHold = 100;
  client.offered = 0;
  client.nextTick = 0;
  client.sock = { readyState: 1, bufferedAmount: 0 };

  assert.equal(client.submitAttestedTape({
    tick: 0,
    prices: tMedians,
    readings: tReadings.map((r) => [r.key, r.prices, r.signature]),
    certSigs: tSigs,
  }), true);
  assert.equal(client.submitAttestedSample({
    tick: 0,
    priceCents: 8298300,
    readings: r0.map((r) => [r.key, r.priceCents, r.signature]),
    certSigs: c0Sigs,
  }), true);
  assert.equal(client.record([0, 0, 0, 0, 0]), true);
  await client.drain();

  assert.equal(sent.length, 1);
  assert.equal(client.batchesSent, 1);
  const stored = decodeTranscript(round.handOver(roundId, eid).bytes);
  assert.equal(stored.batches.length, 1);
  const kinds = stored.batches[0].attests.map((a) => a[1]).sort();
  assert.deepEqual(kinds, [4, 5]);
});

test('certified pre-start tape: leader rank 0 certifies all held tape readings, refuses missing readings, and passes over when silent', async () => {
  let t = START - 64 * 5000;
  const net = network({
    readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => 8290000 + Math.floor((t - START) / 5000) * 10 + i * 100),
    now: () => t,
  });
  for (; t < START; t += 5000) for (const s of net.seats) await s.read();
  t = START - 4000; // one period before start
  // All 7 seats post their tape readings
  for (const s of net.seats) await s.beat();
  t = START - 5000 + SERVE_AFTER_MS;
  // Leader rank 0 certifies the tape
  const led = await net.seats[0].leadCertifiedTape(net.rid, { attempt: 0 });
  assert.equal(led.ok, true, led.why);
  assert.equal(led.readings.length, 7);
  assert.ok(led.sigs.length >= 5);
  for (const s of net.seats) {
    const servedTape = s.list(net.rh).tape;
    assert.ok(servedTape, 'every seat serves the certified tape');
    assert.equal(servedTape.readings.length, 7);
    assert.ok(servedTape.certSigs.length >= 5);
    const check = certifiedPriceTapeStands({
      roundId: net.rid, tick: 0, tapes: servedTape.readings, sigs: servedTape.certSigs,
      committee: net.committee, threshold: 5, verify,
    });
    assert.equal(check.ok, true, check.why);
  }
});

test('a seat refuses to sign a second different certified sample for the same tick (persisted in SQLite across restart)', async () => {
  const k = 12;
  const moment = START + (k - 1) * 5000;
  let t = moment + 300;
  const dbs = [0, 1, 2, 3, 4, 5, 6].map(() => new DatabaseSync(':memory:'));
  const net = network({ readings: MEASURED_PRICES.map((p) => () => p), now: () => t, dbs });
  for (const s of net.seats) await s.beat();
  t = moment + SERVE_AFTER_MS;
  const all7 = net.keys.map((s, i) => ({
    key: toHex(s.pubkey),
    priceCents: MEASURED_PRICES[i],
    signature: toHex(schnorr.sign(priceReadingId({ roundId: net.rid, tick: TICK, priceCents: MEASURED_PRICES[i] }), s.secret)),
  }));
  const idA = certifiedPriceSampleId({ roundId: net.rid, tick: TICK, readings: all7 });
  const askA = { round: net.rh, kind: 'sample', k, attempt: 0, readings: all7, leaderSig: toHex(schnorr.sign(idA, net.keys[5].secret)) };
  const first = net.seats[1].countersign(askA);
  assert.equal(first.ok, true, first.why);
  // Retransmission of the same sample is idempotent
  const sameAgain = net.seats[1].countersign(askA);
  assert.equal(sameAgain.ok, true, sameAgain.why);
  // Simulate restart of seat 1 with the same SQLite database and an altered reading set (different id)
  const restarted = new PriceFeed({ ...net.seats[1].round, db: dbs[1] }, {
    priceRound: () => true, readPrice: async () => MEASURED_PRICES[1], now: () => t,
    peersFor: () => [],
  });
  // Even if seat 1 forgot its in-memory heard readings after restart, SQLite price_signed refuses any second sample id!
  const subset6 = all7.slice(0, 6);
  const idB = certifiedPriceSampleId({ roundId: net.rid, tick: TICK, readings: subset6 });
  const askB = { round: net.rh, kind: 'sample', k, attempt: 0, readings: subset6, leaderSig: toHex(schnorr.sign(idB, net.keys[5].secret)) };
  const second = restarted.countersign(askB);
  assert.equal(second.ok, false);
  assert.match(second.why, /already signed another certified sample/i);
});

test('#5109 at a seat (Round intake): a 1.9 round at 39 and a 2.0 round at 42 take only the certified sample; a 2.0 round at 41 takes today\'s', () => {
  const seats = makeSeats();
  const run = (version) => {
    const rig = openRoundRig(seats, version, TICK);
    const all7 = seats.map((s, i) => signReading(rig.rid, TICK, s, MEASURED_PRICES[i]));
    const certId = certifiedPriceSampleId({ roundId: rig.rid, tick: TICK, readings: all7 });
    const certSigs = seats.slice(0, 5).map((s) => ({ key: s.pubkey, signature: schnorr.sign(certId, s.secret) }));
    const low = () => rig.r.signedBatch(signedBatchOf(makeBatch({ roundId: rig.rid, entryId: rig.eid, tick: TICK, priceCents: 8297900, kind: 2, readings: all7.slice(0, 5) }), rig.signSession));
    const cert = () => rig.r.signedBatch(signedBatchOf(makeBatch({ roundId: rig.rid, entryId: rig.eid, tick: TICK, priceCents: 8298300, kind: 4, readings: all7, certSigs }), rig.signSession));
    return { low, cert };
  };
  for (const v of [CERTIFIED_SAMPLE_VERSION, HELD_FIXES_VERSION]) {
    const a = run(v);
    assert.throws(a.low, /certified/i, `protocol ${v}: the five lowest readings a player picked are refused`);
    assert.equal(a.cert(), 1, `protocol ${v}: the certified sample is taken`);
  }
  const b = run(HOSTING_VERSION);
  assert.equal(b.low(), 1, 'protocol 41: today\'s rule - a threshold subset of readings stands');
  const c = run(HOSTING_VERSION);
  assert.throws(c.cert, /certified price/i, 'protocol 41: a certified sample is not this round\'s scheme');
});

test('#5109 at the feed: a round at 42 is certified by the committee as at 39; a round at 41 is not', async () => {
  const k = 12;
  const moment = START + (k - 1) * 5000;
  let t = moment + 300;
  const net = network({ readings: MEASURED_PRICES.map((p) => () => p), now: () => t, version: HELD_FIXES_VERSION });
  for (const s of net.seats) await s.beat();
  t = moment + SERVE_AFTER_MS;
  const led = await net.seats[5].leadCertifiedSample(net.rid, k, { attempt: 0 });
  assert.equal(led.ok, true, led.why);
  assert.equal(led.priceCents, 8298300);
  for (const s of net.seats) assert.equal(s.list(net.rh).samples[0].priceCents, 8298300);
  let t41 = moment + 300;
  const net41 = network({ readings: MEASURED_PRICES.map((p) => () => p), now: () => t41, version: HOSTING_VERSION });
  for (const s of net41.seats) await s.beat();
  t41 = moment + SERVE_AFTER_MS;
  const led41 = await net41.seats[5].leadCertifiedSample(net41.rid, k, { attempt: 0 });
  assert.equal(led41.ok, false, 'a round at 41 is certified');
  const res = net41.seats[0].countersign({ round: net41.rh, kind: 'sample', k, attempt: 0, readings: [], leaderSig: '00'.repeat(64) });
  assert.equal(res.ok, false);
  assert.match(res.why, /does not use certified price samples/);
});
