// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PRICE SIGNATURE IS CHECKED ONCE at a seat (price-feed.js): the readings it holds come again in the leader's countersign ask and in the
// certified sample. Good and bad answers are kept, in a cache of the price feed's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { HELD_FIXES_VERSION } from '../../arena-protocol/src/constants.js';
import { priceReadingId, sampleTick, sampleLeaderIndex, certifiedPriceSampleId } from '../../arena-protocol/src/price-sample.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed } from '../src/price-feed.js';
import { verifySchnorrKept } from '../src/verified.js';

// every signature check that reaches libsecp256k1 (schnorr.js asks this module each time)
const secp = createRequire(new URL('../src/schnorr.js', import.meta.url))('tiny-secp256k1');
let checks = 0;
const real = secp.verifySchnorr;
secp.verifySchnorr = (...a) => { checks += 1; return real(...a); };

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000, K = 12, TICK = sampleTick(K), PRICE = 8298300;
const KEYS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 50); return { secret, pubkey: schnorr.getPublicKey(secret) }; });

/** Seat 0 of a seven-seat round, holding nothing yet, just after sample K's moment. */
function seat() {
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: HELD_FIXES_VERSION, nodes: KEYS.map((k) => k.pubkey),
    committeeTimeMs: BigInt(START - 60000), startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 300000), stakeMsat: 0n });
  const contract = decodeRoundContract(bytes), rid = roundIdOf(contract), rh = toHex(rid);
  const feed = new PriceFeed({ identity: KEYS[0], get pubkey() { return KEYS[0].pubkey; }, get: (id) => (toHex(id) === rh ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }] }, { priceRound: () => true, readPrice: async () => PRICE, now: () => START + (K - 1) * 5000 + 300 });
  const readingOf = (k) => ({ key: toHex(k.pubkey), priceCents: PRICE, signature: toHex(schnorr.sign(priceReadingId({ roundId: rid, tick: TICK, priceCents: PRICE }), k.secret)) });
  const post = (r) => feed.reading({ round: rh, kind: 'sample', k: K, ...r });
  return { feed, rid, rh, contract, readingOf, post };
}

test('a seat checks a price signature once: the readings it holds are not checked again in a countersign ask or a certified sample', () => {
  const s = seat();
  const signers = KEYS.slice(1, 6), readings = signers.map(s.readingOf);
  checks = 0;
  for (const r of readings) assert.equal(s.post(r).ok, true);
  assert.equal(checks, 5, 'five readings, five checks');
  const id = certifiedPriceSampleId({ roundId: s.rid, tick: TICK, readings });
  const leader = KEYS.find((k) => toHex(k.pubkey) === toHex(s.contract.nodes[sampleLeaderIndex(K, 7, 0)]));
  checks = 0;
  const signed = s.feed.countersign({ round: s.rh, kind: 'sample', k: K, attempt: 0, readings, leaderSig: toHex(schnorr.sign(id, leader.secret)) });
  assert.equal(signed.ok, true, signed.why);
  assert.equal(checks, 1, 'the ask: only its leader\'s signature is new');
  const sigs = signers.map((k) => ({ key: toHex(k.pubkey), signature: toHex(schnorr.sign(id, k.secret)) }));
  checks = 0;
  const held = s.feed.holdCertified({ round: s.rh, kind: 'sample', k: K, readings, sigs });
  assert.equal(held.ok, true, held.why);
  assert.equal(checks, 5, 'the certified sample: only its five countersignatures are new');
  // a signature that does not verify is refused the same way each time, and checked once
  const bad = { ...s.readingOf(KEYS[6]), signature: toHex(schnorr.sign(b32(9), KEYS[6].secret)) };
  checks = 0;
  const first = s.post(bad);
  assert.equal(first.why, 'that reading does not verify');
  assert.deepEqual(s.post(bad), first);
  assert.equal(checks, 1);
  // the kept answer is for that price only: the same signature under another price is checked and refused (a feed that holds no reading, same cache)
  checks = 0;
  assert.equal(seat().post({ ...readings[0], priceCents: PRICE + 1 }).why, 'that reading does not verify');
  assert.equal(checks, 1);
});

test('junk under a committee key pushes out price answers only, not the seat\'s shared signature cache', () => {
  const s = seat();
  const message = b32(8), signature = schnorr.sign(message, KEYS[1].secret);
  assert.equal(verifySchnorrKept(signature, message, KEYS[1].pubkey), true);
  const good = s.readingOf(KEYS[2]), junk = Buffer.from(good.signature, 'hex');
  checks = 0;
  // one more than the shared cache holds, each a signature of its own (the middle of s overwritten: well formed, never valid)
  for (let i = 0; i <= 16384; i += 1) { junk.writeUInt32BE(i, 48); assert.equal(s.post({ ...good, signature: junk.toString('hex') }).ok, false); }
  assert.equal(checks, 16385, 'every junk signature was checked');
  checks = 0;
  assert.equal(verifySchnorrKept(signature, message, KEYS[1].pubkey), true);
  assert.equal(checks, 0, 'the shared answer is still held');
});
