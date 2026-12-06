// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 sm1 census-4 (state-machine audit, find-only): an EARLY RESEAT (#4455) is drawn the moment the tip reaches its draw block D
// (0 confirmations) from the hash of block D, and kept once per (table, H) for good (INSERT OR IGNORE, "never recomputed after").
// A one-block reorg of D between two seats' passes leaves them holding two different reseats of one table (different seed, so a
// different seating; different reseatDigest, so neither gathers the page's threshold), and the seat that drew on the orphaned block
// never draws again: its record names a block hash its own chain no longer holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const GAME = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const ANCHOR = toHex(b32(0xa7));
const verify = (s, m, k) => schnorr.verify(s, m, k);
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 40,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};
const census = (keys) => keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));

test('wf1489 sm1 census-4: a one-block reorg of the early reseat draw block splits the seats for good', async () => {
  const rounds = Array.from({ length: 14 }, () => new Round(openStore(':memory:')));
  const keys = rounds.map((r) => r.pubkey);
  const chain = { tip: 108, reorged: false };
  // block 108 is X before the reorg, Y after (a one-block testnet4 reorg at the tip)
  const hashAt = (h) => (h > chain.tip ? null : toHex(b32(h === 108 && chain.reorged ? 0xee : (h & 0xff))));
  const keeperOf = (i) => createEarlyReseat({ db: rounds[i].db, me: rounds[i].pubkey, sign: (d) => schnorr.sign(d, rounds[i].identity.secret), verify,
    fetcher: async () => new Response('none', { status: 404 }), seats: () => [],
    tipHeight: async () => chain.tip, blockHashAt: async (h) => hashAt(h), blockTimeAt: null,
    censusEntriesAt: async () => census(keys), log: () => {} });
  const S = keys.slice(0, 7);
  const nodes = S.map(toHex).sort();
  const absent = [4, 5, 6].map((i) => toHex(keys[i]));
  // f+1 = 3 STALLED words of the seated members 0, 1, 2 (tip 108: H = 108, a grid block)
  const words = [0, 1, 2].map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 108, nodes, absent, signer: keys[i] },
    (d) => schnorr.sign(d, rounds[i].identity.secret)));
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: nodes, drawn: S, slots: 7 };

  const a = keeperOf(7), b = keeperOf(8);
  a.takeWords(words, ctx); b.takeWords(words, ctx);
  // seat 7's minute pass runs while block 108 is X
  const ea = await a.evaluate(ctx, CONTRACT);
  assert.ok(ea.reseated, ea.why);
  // block 108 is reorged to Y; seat 8's pass runs after
  chain.reorged = true;
  const eb = await b.evaluate(ctx, CONTRACT);
  assert.ok(eb.reseated, eb.why);
  // seat 7 passes again on the new chain
  const ea2 = await a.evaluate(ctx, CONTRACT);
  const ra = a.latest(ANCHOR), rb = b.latest(ANCHOR);
  console.log(`  FACTS: seat 7 kept block ${ra.blockHash.slice(0, 8)} seated ${ra.seated.settlement.map((k) => k.slice(0, 6)).join(',')}; `
    + `seat 8 kept ${rb.blockHash.slice(0, 8)} seated ${rb.seated.settlement.map((k) => k.slice(0, 6)).join(',')}; seat 7 second pass: ${ea2.why || 'reseated'}`);
  assert.equal(ra.blockHash, hashAt(108), 'seat 7 still serves a reseat drawn on block 108 its own chain no longer holds');
  assert.deepEqual(ra, rb, 'two seats keep two different early reseats of one table');
});
