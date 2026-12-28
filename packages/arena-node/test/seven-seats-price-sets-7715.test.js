// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULE (kanban #7715, ruling on #7006): a seat takes a player's batch with any price set of a tick whose certificate stands - enough of the
// round's seats signed exactly that set - also when it already knows a larger certified set of that tick. A set without that is refused.
// Seven serve() daemons, each with its own key and store, wired by server.js as a live seat is; every batch goes in over the seat's /play socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { WebSocket } from 'ws';
import { HELD_FIXES_VERSION } from '../../arena-protocol/src/constants.js';
import { priceReadingId, sampleTick, certifiedPriceSampleId, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { decodeRoundContract, encodeRoundContract, entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, decodeInputBatch, signedBatchOf, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { HOSTED } from './plugins/hosted.js';
import { assumeAssigned } from './assignment.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const K = 12;                                   // the first price sample the players' runs carry
const SAMPLES = [K, K + 1, K + 2];              // each run goes on over three sample ticks, one batch for each
const PRICES = [8297700, 8297800, 8297900, 8298300, 8298800, 8298900, 8299000];   // seat i's reading
const LARGE = [0, 1, 2, 3, 4, 5, 6], SMALL = [0, 1, 2, 3, 4, 5];                  // two certified sets of one tick, one inside the other
const sortedMedian = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };

// one frame to one seat; resolves with the seat's answer to it
const say = (port, frame) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  ws.on('open', () => ws.send(frame));
  ws.on('message', (d) => { resolve(d.toString()); ws.close(); });
  ws.on('error', reject);
  ws.on('close', () => reject(new Error('the seat closed the socket without an answer')));
});

/** Seven seats, one Next Block round open at each with the seven as its committee, and two players entered at all of them. */
async function stand(t) {
  const seats = [];
  t.after(async () => { for (const d of seats) await d.close(); });
  for (let i = 0; i < 7; i++) {
    seats.push(await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => 1234,
      priceFeed: { readPrice: async () => PRICES[i] } }));
  }
  const keys = seats.map((d) => d.round.identity).sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));
  const nodes = keys.map((k) => k.pubkey);
  const c = { ...decodeRoundContract(fromHex(CONTRACT_HEX)), protocolVersion: HELD_FIXES_VERSION, networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH,
    censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n,
    entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
    federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
    spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes };
  decodeRoundContract(encodeRoundContract(c));   // the contract is one a seat can read back
  const rids = seats.map((d) => { const rid = d.round.open(c); assumeAssigned(d.round, rid, nodes); return rid; });
  const rid = rids[0];
  assert.ok(rids.every((x) => toHex(x) === toHex(rid)), 'the seven seats hold one round');

  const player = (n) => {
    const sk = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: b32(n), sessionPubkey: ed25519.getPublicKey(sk), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n,
      donationMsat: 0n, joinTick: sampleTick(K), worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33),
      feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const proof = ed25519.sign(entryProofDigest(entryIdOf(entry)), sk);
    const eid = seats.map((d) => d.round.enter(entry, { proof }))[0];
    return { eid, head: new Uint8Array(32), sign: (id) => ed25519.sign(id, sk) };
  };

  /**
   * The player's next batch: every tick from sample k up to the next one, with the certified set of the readings of `js`, the certificate
   * signed by `signers`. `broken` names a signer whose certificate signature is not over this set.
   */
  const batch = (p, k, js, signers = [0, 1, 2, 3, 4], broken = null) => {
    const tick = sampleTick(k), ticks = sampleTick(k + 1) - tick;
    const readings = js.map((j) => ({ key: keys[j].pubkey, priceCents: PRICES[j],
      signature: schnorr.sign(priceReadingId({ roundId: rid, tick, priceCents: PRICES[j] }), keys[j].secret) }));
    const id = certifiedPriceSampleId({ roundId: rid, tick, readings });
    const cents = sortedMedian(js.map((j) => PRICES[j]));
    const decoded = decodeInputBatch(encodeInputBatch({ roundId: rid, entryId: p.eid, previousHash: p.head, firstTick: tick,
      ticks: Array.from({ length: ticks }, () => [0, 0, 0, 0, 0]), liquidations: [], loads: [], samples: [[tick, centsToTapeUnits(cents)]], tapes: [],
      attests: [[tick, 4, cents, readings.map((r) => [r.key, r.priceCents, r.signature]),
        signers.map((j) => [keys[j].pubkey, schnorr.sign(j === broken ? b32(0x11) : id, keys[j].secret)])]] }));
    const frame = signedBatchOf(decoded, p.sign);
    return { frame, id: splitSignedBatch(frame).id, ticks };
  };

  /** The batch goes to all seven; `taken` moves the player's chain on. Answers each seat's answer, in the seats' order. */
  const all = (b) => Promise.all(seats.map((d) => say(d.port, b.frame)));
  const taken = async (p, b, what) => {
    assert.deepEqual(await all(b), seats.map(() => String(b.ticks)), what);
    p.head = b.id;
  };
  const refused = async (b, what) => {
    for (const [i, answer] of (await all(b)).entries()) assert.match(answer, /^error .*does not stand/, `${what} (seat ${i}: ${answer})`);
  };
  return { seats, batch, taken, refused, one: player(5), two: player(6) };
}

test('B1: after all seven seats took one player\'s batches with the larger certified set of a tick, they take the other player\'s batches with the smaller one', async (t) => {
  const s = await stand(t);
  assert.notEqual(sortedMedian(LARGE.map((j) => PRICES[j])), sortedMedian(SMALL.map((j) => PRICES[j])), 'the two certified sets play different prices');
  // B3: the larger set is known at every seat before the other player's first batch comes - each of the seven answered that it stored it
  for (const k of SAMPLES) await s.taken(s.one, s.batch(s.one, k, LARGE), `every seat takes the larger set of sample ${k}`);
  // B1: the whole of the other run, three sample ticks of it, at all seven
  for (const k of SAMPLES) await s.taken(s.two, s.batch(s.two, k, SMALL), `every seat takes the smaller certified set of sample ${k}, the run goes on`);
});

test('B2: a set of the tick that too few of the seats signed is refused by all seven, before and after the larger set is known', async (t) => {
  const s = await stand(t);
  // five names on the certificate, four signatures that hold: one under the five of seven
  await s.refused(s.batch(s.two, K, SMALL, [0, 1, 2, 3, 4], 4), 'refused before any larger set was seen');
  await s.refused(s.batch(s.two, K, SMALL, [0, 1, 2, 3]), 'four signers are refused before');
  await s.taken(s.one, s.batch(s.one, K, LARGE), 'every seat takes the larger set');
  // other bytes than before, so each seat checks them anew and does not answer from its memory of the first refusal
  await s.refused(s.batch(s.two, K, SMALL, [1, 2, 3, 4, 5], 5), 'refused after the larger set is known');
  await s.refused(s.batch(s.two, K, SMALL, [1, 2, 3, 4]), 'four signers are refused after');
});
