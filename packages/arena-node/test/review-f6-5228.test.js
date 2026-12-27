// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Review of F6 (kanban #5228, ruling 15535) at 08eae3c325: four tests that fail there, one per review finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { readFileSync } from 'node:fs';
import { HELD_FIXES_VERSION, CERTIFIED_SAMPLE_VERSION } from '../../arena-protocol/src/constants.js';
import { priceReadingId, sampleTick, sampleLeaderIndex, certifiedPriceSampleId, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, decodeInputBatch, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed, SERVE_AFTER_MS, CERT_LEADER_WAIT_MS, priceRefusalAsJson } from '../src/price-feed.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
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
const K = 12, TICK = sampleTick(K);
const PRICES = [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000];
const KEYS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 50); return { secret, pubkey: schnorr.getPublicKey(secret) }; })
  .sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));

// server.js as it answers POST /price-cert-sign: JSON on ok; on a refusal JSON when priceRefusalAsJson says so (the rule server.js itself
// answers by since kanban #5246), plain text (text(res, status, why)) otherwise. `old`: the answer at 08eae3c325 - JSON on a refusal ONLY when
// it carries `certified`. Real Response objects, so price-feed.js cappedJson reads the body stream.
function asServerAnswers(door, got, old = false) {
  if (got.ok === false) {
    if (old ? door === 'price-cert-sign' && got.certified : priceRefusalAsJson(door, got)) return new Response(JSON.stringify(got), { status: got.status || 409, headers: { 'content-type': 'application/json' } });
    return new Response(String(got.why), { status: got.status || 409, headers: { 'content-type': 'text/plain' } });
  }
  return new Response(JSON.stringify(got), { status: 200, headers: { 'content-type': 'application/json' } });
}

function scene({ version = HELD_FIXES_VERSION, wire = false, oldWire = false } = {}) {
  const keys = KEYS;
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: version, nodes: keys.map((k) => k.pubkey), committeeTimeMs: BigInt(START - 60000),
    startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 300000), stakeMsat: 0n });
  const rid = roundIdOf(decodeRoundContract(bytes)), rh = toHex(rid);
  const moment = START + (K - 1) * 5000;
  const clock = { t: moment + 300 };
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const door = /^seat\d\/([a-z-]+)/.exec(url)[1];
    const body = o && o.body ? JSON.parse(o.body) : null;
    const got = door === 'price-cert-sign' ? seats[i].countersign(body) : door === 'price-cert' ? seats[i].holdCertified(body) : { ok: false, why: 'not used here' };
    if (wire || oldWire) return asServerAnswers(door, got, oldWire);
    return { ok: got.ok !== false, status: got.ok === false ? (got.status || 409) : 200, json: async () => got };
  };
  keys.forEach((k, i) => seats.push(new PriceFeed({ identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === rh ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }] }, { priceRound: () => true, readPrice: async () => PRICES[i], now: () => clock.t, fetcher,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) })));
  const readingOf = (j) => ({ round: rh, kind: 'sample', k: K, priceCents: PRICES[j], key: toHex(keys[j].pubkey),
    signature: toHex(schnorr.sign(priceReadingId({ roundId: rid, tick: TICK, priceCents: PRICES[j] }), keys[j].secret)) });
  for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++) assert.equal(seats[i].reading(readingOf(j)).ok, true);
  for (const i of [3, 4, 6]) assert.equal(seats[i].reading(readingOf(6)).ok, true);
  const leadAll = async () => {
    const tried = [];
    for (let a = 0; a < 7; a++) {
      clock.t = moment + SERVE_AFTER_MS + a * CERT_LEADER_WAIT_MS;
      const lead = sampleLeaderIndex(K, 7, a);
      const got = await seats[lead].leadCertifiedSample(rid, K, { attempt: a });
      tried.push(`attempt ${a} seat ${lead}: ${got.ok ? 'certified' : got.why}`);
      if (got.ok) break;
    }
    return tried;
  };
  return { seats, rh, rid, keys, readingOf, clock, moment, leadAll };
}

// LEAD 1: rule 1 of 15535 over the real wire answer
test('lead 1: over server.js\'s answer to POST /price-cert-sign, the refusing seats\' missing readings reach the leader and the first attempt certifies', async () => {
  const s = scene({ wire: true });
  const tried = await s.leadAll();
  assert.match(tried[0], /^attempt 0 seat 5: certified$/, `point 1 (missing readings sent to the leader) must work over HTTP:\n  ${tried.join('\n  ')}`);
});

// FINDING: the F6 test's own point-1 assertion (assert.match(tried[0], /certified/)) also matched a refusal. Since kanban #5246 it is anchored
// (/^attempt 0 seat \d: certified$/): with point 1 switched off (the answer of 08eae3c325, `missing` as text) that check now fails, as it must.
test('the F6 test\'s point-1 check fails with point 1 switched off (its regex no longer matches the refusal text)', async () => {
  const s = scene({ oldWire: true });
  const tried = await s.leadAll();
  console.log('tried over the old wire:\n  ' + tried.join('\n  '));
  assert.match(tried[0], /certified/, 'the refusal text holds the word "certified" (why the loose check passed)');
  assert.doesNotMatch(tried[0], /^attempt 0 seat \d: certified$/, 'with point 1 broken, the F6 test\'s anchored check of tried[0] fails');
  const f6 = readFileSync(new URL('./sm5152-certified-sample-split.test.js', import.meta.url), 'utf8');
  assert.ok(!/assert\.match\(tried\[0\], \/certified\/,/.test(f6), 'the F6 test no longer checks point 1 with the loose regex');
});

// LEAD 3: the version gate - a round of 39 (1.9's rule, run "exactly as a 1.9 seat does") keeps ONE signed set per tick
test('lead 3: at protocol 39 a seat that signed set A refuses to countersign a later attempt\'s strict superset B (one signed set per tick, unchanged)', () => {
  const s = scene({ version: CERTIFIED_SAMPLE_VERSION });
  const set = (js) => js.map((j) => { const r = s.readingOf(j); return { key: r.key, priceCents: r.priceCents, signature: r.signature }; }).sort((a, b) => (a.key < b.key ? -1 : 1));
  const ask = (js, attempt) => {
    const readings = set(js);
    const id = certifiedPriceSampleId({ roundId: s.rid, tick: TICK, readings });
    const leader = s.keys[sampleLeaderIndex(K, 7, attempt)];
    return { round: s.rh, kind: 'sample', k: K, attempt, readings, leaderSig: toHex(schnorr.sign(id, leader.secret)) };
  };
  s.clock.t = s.moment + SERVE_AFTER_MS;
  const a = s.seats[0].countersign(ask([0, 1, 2, 3, 4, 5], 0));
  assert.equal(a.ok, true, `seat 0 signs A: ${a.why}`);
  s.clock.t = s.moment + SERVE_AFTER_MS + CERT_LEADER_WAIT_MS;
  const b = s.seats[0].countersign(ask([0, 1, 2, 3, 4, 5, 6], 1));
  assert.equal(b.ok, false, 'a 39 round keeps the 1.9 rule: a second set for the tick is refused, even a superset');
});

// LEAD 2: rule 3 of 15535 at the batch door - a smaller certified set is refused once the larger is known
function roundRig(version) {
  const r = new Round(openStore(), () => 1234, { plugins: HOSTED });
  const nodes = KEYS.map((s) => s.pubkey);
  const c = { protocolVersion: version, networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
    slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
    spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes };
  const rid = r.open(c);
  assumeAssigned(r, rid, nodes);
  r.pricesRequired = () => true;
  const player = (n) => {
    const sk = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: b32(n), sessionPubkey: ed25519.getPublicKey(sk), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: TICK, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
    const eid = r.enter(entry, { proof: ed25519.sign(entryProofDigest(entryIdOf(entry)), sk) });
    return { eid, sign: (id) => ed25519.sign(id, sk) };
  };
  return { r, rid, player };
}
const sortedMedian = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
function certBatch(rid, eid, js, signers) {
  const readings = js.map((j) => ({ key: KEYS[j].pubkey, priceCents: PRICES[j], signature: schnorr.sign(priceReadingId({ roundId: rid, tick: TICK, priceCents: PRICES[j] }), KEYS[j].secret) }));
  const id = certifiedPriceSampleId({ roundId: rid, tick: TICK, readings });
  const cents = sortedMedian(js.map((j) => PRICES[j]));
  const b = { roundId: rid, entryId: eid, previousHash: new Uint8Array(32), firstTick: TICK, ticks: [[0, 0, 0, 0, 0]], liquidations: [], loads: [],
    samples: [[TICK, centsToTapeUnits(cents)]], tapes: [],
    attests: [[TICK, 4, cents, readings.map((r) => [r.key, r.priceCents, r.signature]), signers.map((j) => [KEYS[j].pubkey, schnorr.sign(id, KEYS[j].secret)])]] };
  return { batch: decodeInputBatch(encodeInputBatch(b)), cents };
}

// RULED ANEW (#7006 comment 19426, in place of point 3 at this door; kanban #7715): any set whose certificate stands is taken
test('lead 2: at 42 a player\'s batch with a larger certified set for a tick does not make the seat refuse another player\'s smaller one', () => {
  const g = roundRig(HELD_FIXES_VERSION);
  const p1 = g.player(5), p2 = g.player(6), p3 = g.player(8);
  // B = all 7 readings, A = B without seat 6's: nested, both certified by 5 of 7 (seats 0..4 signed A, then the superset B, which 15535 point 2 allows)
  const big = certBatch(g.rid, p1.eid, [0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4]);
  const small = certBatch(g.rid, p2.eid, [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4]);
  assert.notEqual(big.cents, small.cents, 'the two certified medians differ');
  g.r.heldCertifiedSize = () => 7;   // as a seat's price feed that holds the larger set was wired until #7715
  assert.equal(g.r.signedBatch(signedBatchOf(big.batch, p1.sign)), 1, 'the larger certified set is taken');
  assert.equal(g.r.signedBatch(signedBatchOf(small.batch, p2.sign)), 1, 'an honest run with the set it was served goes on, whoever played a larger one first');
  // a set the threshold did not sign is refused as ever
  const bare = certBatch(g.rid, p3.eid, [0, 1, 2, 3, 4, 5], [0, 1, 2, 3]);
  assert.throws(() => g.r.signedBatch(signedBatchOf(bare.batch, p3.sign)), /does not stand/);
});
