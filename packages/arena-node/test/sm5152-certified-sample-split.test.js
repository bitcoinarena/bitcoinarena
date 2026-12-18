// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): ONE SEAT'S LATE READING SPLITS THE COMMITTEE AND NO SAMPLE OF THAT TICK IS EVER CERTIFIED.
//
// The certified sample (kanban #3864, #5109; 42 runs it): a seat countersigns a leader's set only if it holds no reading the set lacks, and
// only one set per tick (persisted "signed no other"). A leader that builds a set signs it first (the same guard). So when seat 6's reading of
// a tick reaches seats 3 and 4 but not the primary leader (seat 5) nor seats 0, 1, 2 - by network timing, or because seat 6 sends it that
// way on purpose - the primary set A (without it) gets 5, 0, 1, 2 (4 of 7) and the pass-over set B (with it) gets 6, 3, 4 (3 of 7); every
// later rank already signed A or B. Five signatures are never reached, at any attempt: the tick stays uncertified for good, and a 42 round
// takes no batch past it (a sample without the committee's certificate is refused). Nobody did anything slashable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { HELD_FIXES_VERSION, CERTIFIED_SAMPLE_VERSION } from '../../arena-protocol/src/constants.js';
import { priceReadingId, sampleTick, sampleLeaderIndex } from '../../arena-protocol/src/price-sample.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed, SERVE_AFTER_MS, CERT_LEADER_WAIT_MS, priceRefusalAsJson } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const K = 12, TICK = sampleTick(K);
const PRICES = [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000];

// server.js's answer to a POST /price-cert-sign, by the same rule (priceRefusalAsJson): real Response objects, so price-feed.js reads the body
// stream as it does over HTTP (kanban #5246, review of #5228 F6 findings 1 and 4)
function overTheWire(door, got) {
  if (got.ok === false) {
    if (priceRefusalAsJson(door, got)) return new Response(JSON.stringify(got), { status: got.status || 409, headers: { 'content-type': 'application/json' } });
    return new Response(String(got.why), { status: got.status || 409, headers: { 'content-type': 'text/plain' } });
  }
  return new Response(JSON.stringify(got), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function splitScene({ withMissing = true, lead = true, wire = false } = {}) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 50); return { secret, pubkey: schnorr.getPublicKey(secret) }; })
    .sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: HELD_FIXES_VERSION, nodes: keys.map((k) => k.pubkey), committeeTimeMs: BigInt(START - 60000),
    startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 300000), stakeMsat: 0n });
  const rid = roundIdOf(decodeRoundContract(bytes)), rh = toHex(rid);
  const moment = START + (K - 1) * 5000;
  let t = moment + 300;
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const door = /^seat\d\/([a-z-]+)/.exec(url)[1];
    const body = o && o.body ? JSON.parse(o.body) : null;
    const got = door === 'price-cert-sign' ? seats[i].countersign(body) : door === 'price-cert' ? seats[i].holdCertified(body) : { ok: false, why: 'not used here' };
    if (!withMissing && got && got.missing) delete got.missing;   // a seat that does not send the readings it holds (point 1 off)
    if (wire) return overTheWire(door, got);
    return { ok: got.ok !== false, status: got.ok === false ? (got.status || 409) : 200, json: async () => got };
  };
  keys.forEach((k, i) => seats.push(new PriceFeed({ identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === rh ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }] }, { priceRound: () => true, readPrice: async () => PRICES[i], now: () => t, fetcher,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) })));
  const readingOf = (j) => ({ round: rh, kind: 'sample', k: K, priceCents: PRICES[j], key: toHex(keys[j].pubkey),
    signature: toHex(schnorr.sign(priceReadingId({ roundId: rid, tick: TICK, priceCents: PRICES[j] }), keys[j].secret)) });
  // readings 0..5 reach every seat; seat 6's reaches seats 3, 4 and itself only
  for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++) assert.equal(seats[i].reading(readingOf(j)).ok, true);
  for (const i of [3, 4, 6]) assert.equal(seats[i].reading(readingOf(6)).ok, true);
  const tried = [];
  for (let a = 0; a < (lead ? 7 : 0); a++) {
    t = moment + SERVE_AFTER_MS + a * CERT_LEADER_WAIT_MS;
    const lead = sampleLeaderIndex(K, 7, a);
    const got = await seats[lead].leadCertifiedSample(rid, K, { attempt: a });
    tried.push(`attempt ${a} seat ${lead}: ${got.ok ? 'certified' : got.why}`);
    if (got.ok) break;
  }
  const held = seats.filter((s) => s.list(rh).samples.some((x) => x.tick === TICK)).length;
  return { held, tried, seats, rh, rid, keys, readingOf };
}


test('#5152 #5228 a reading that reaches only part of the committee does not leave a tick of a 42 round uncertified at every attempt (missing readings sent)', async () => {
  const { held, tried } = await splitScene();
  assert.ok(held > 0, `tick ${TICK} is certified at no seat after every rank led:\n  ${tried.join('\n  ')}`);
  // anchored: a refusal's text can hold the word "certified" too (kanban #5246, review finding 4)
  assert.match(tried[0], /^attempt 0 seat \d: certified$/, `the first leader rebuilds with the readings the refusing seats sent (point 1):\n  ${tried.join('\n  ')}`);
});

test('#5246 #5228 point 1 over server.js\'s answer: the refusing seats\' missing readings reach the leader over HTTP and the first attempt certifies', async () => {
  const { held, tried } = await splitScene({ wire: true });
  assert.ok(held > 0, `tick ${TICK} is certified at no seat:\n  ${tried.join('\n  ')}`);
  assert.match(tried[0], /^attempt 0 seat \d: certified$/, `point 1 must work over HTTP:\n  ${tried.join('\n  ')}`);
});

test('#5228 point 2 alone: with no readings sent back, a later leader\'s superset is countersigned by the seats that signed the smaller set', async () => {
  const { held, tried } = await splitScene({ withMissing: false });
  assert.ok(held > 0, `tick ${TICK} is certified at no seat after every rank led:\n  ${tried.join('\n  ')}`);
  assert.ok(tried.length > 1, 'the first attempt split the committee; a later one certified the superset');
});

test('#5228 point 3: the certified set with the most readings stands; a smaller one is refused once the larger is held', async () => {
  const { seats, rh, rid, keys, readingOf } = await splitScene({ lead: false });
  const cert = (js, signers) => {
    const readings = js.map((j) => { const r = readingOf(j); return { key: r.key, priceCents: r.priceCents, signature: r.signature }; }).sort((a, b) => (a.key < b.key ? -1 : 1));
    const id = certifiedPriceSampleId({ roundId: rid, tick: TICK, readings });
    return { round: rh, kind: 'sample', k: K, readings, sigs: signers.map((j) => ({ key: toHex(keys[j].pubkey), signature: toHex(schnorr.sign(id, keys[j].secret)) })), id: toHex(id) };
  };
  const A = cert([0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4]), B = cert([0, 1, 2, 3, 4, 5, 6], [2, 3, 4, 5, 6]);
  const x = seats[0];
  assert.equal(x.holdCertified(A).ok, true);
  const b = x.holdCertified(B);
  assert.equal(b.ok, true, `the larger set replaces the smaller: ${b.why}`); assert.equal(b.id, B.id);
  const again = x.holdCertified(A);
  assert.equal(again.ok, false, 'the smaller set is refused once the larger is held');
  const y = seats[1];
  assert.equal(y.holdCertified(B).ok, true);
  assert.equal(y.holdCertified(A).ok, false, 'the same at a seat that learned the larger first');
});

// SPEC RULING #5228 (comment 15535): refusing seats send the missing readings, a strict superset may be countersigned, the set with the most
// readings stands, TWO_CERTIFIED_SAMPLES only for two sets of one key that are not nested
import { encodeSignedCertifiedPriceSample, certifiedPriceSampleId } from '../../arena-protocol/src/price-sample.js';
import { twoCertifiedSamplesProof, slashHoldsOnTwoCertifiedSamples } from '../../arena-protocol/src/slash.js';

test('#5228 TWO_CERTIFIED_SAMPLES: two nested sets signed by one key are no offence; two sets that are not nested are', () => {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 50); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const rid = b32(9), tick = TICK, me = keys[0];
  const rd = (j, cents = PRICES[j]) => ({ key: keys[j].pubkey, priceCents: cents });
  const signed = (readings) => {
    const sample = { roundId: rid, tick, readings };
    return encodeSignedCertifiedPriceSample({ sample, sig: schnorr.sign(certifiedPriceSampleId({ roundId: rid, tick, readings }), me.secret) });
  };
  const verify = (s, m, k) => schnorr.verify(s, m, k);
  const committee = keys.map((k) => k.pubkey);
  const advert = { nodePubkey: me.pubkey, bondTxid: b32(3), bondVout: 0 };
  const judge = (a, b, protocolVersion = HELD_FIXES_VERSION) => slashHoldsOnTwoCertifiedSamples({ proof: twoCertifiedSamplesProof({ nodePubkey: me.pubkey, a, b, bondTxid: b32(3), bondVout: 0 }), signedSamples: [a, b], advert, committee, verify, protocolVersion });
  const A = signed([0, 1, 2, 3, 4].map((j) => rd(j))), B = signed([0, 1, 2, 3, 4, 5].map((j) => rd(j)));
  const nested = judge(A, B);
  assert.equal(nested.slashed, false); assert.match(nested.why, /strictly growing/);
  const C = signed([0, 1, 2, 3, 5].map((j) => rd(j)));
  assert.equal(judge(A, C).slashed, true, 'neither holds the other');
  const D = signed([0, 1, 2, 3, 4, 5].map((j) => rd(j, j === 4 ? PRICES[4] + 1 : PRICES[j])));
  assert.equal(judge(A, D).slashed, true, 'the same keys with another price are not nested');
  // a round of 39 keeps the 1.9 rule: any second set for the tick is the offence, nested or not; no version named = the 1.9 rule (kanban #5246)
  assert.equal(judge(A, B, CERTIFIED_SAMPLE_VERSION).slashed, true, 'at 39 a strict superset signed later is TWO_CERTIFIED_SAMPLES');
  assert.equal(judge(A, B, null).slashed, true, 'with no round version the nested exemption does not apply');
});
