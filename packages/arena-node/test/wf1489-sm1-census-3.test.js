// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 sm1 census-3 (state-machine audit, find-only): a second early reseat of one table at the same H (#4455).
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

// census-3: the reseated seating's own key can also fail (its members are drawn from a thin census); its STALLED words are signed at the
// tip of that moment. When no block came since the first reseat's draw (testnet4 gaps; 64 attempts take ~21 min), the second trigger's H
// is the first one's: early_reseats is keyed (anchor, h), the INSERT OR IGNORE drops the second reseat, evaluate answers "no trigger"
// every pass, and the table stays on a seating that cannot form a key - for good, its words fixed H.
test('wf1489 sm1 census-3: a second early reseat whose words round to the same H is never kept - the table stays stuck', async () => {
  const rounds = Array.from({ length: 14 }, () => new Round(openStore(':memory:')));
  const keys = rounds.map((r) => r.pubkey);
  const idxOf = (hex) => keys.findIndex((k) => toHex(k) === hex);
  const chain = { tip: 108 };
  const logs = [];
  const keeper = createEarlyReseat({ db: rounds[13].db, me: rounds[13].pubkey, sign: (d) => schnorr.sign(d, rounds[13].identity.secret), verify,
    fetcher: async () => new Response('none', { status: 404 }), seats: () => [],
    tipHeight: async () => chain.tip, blockHashAt: async (h) => (h > chain.tip ? null : toHex(b32(h & 0xff))), blockTimeAt: null,
    censusEntriesAt: async () => census(keys), log: (s) => logs.push(s) });
  const S = keys.slice(0, 7);
  const nodes = S.map(toHex).sort();
  const words = [0, 1, 2].map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 107, nodes, absent: [4, 5, 6].map((j) => toHex(keys[j])), signer: keys[i] },
    (d) => schnorr.sign(d, rounds[i].identity.secret)));
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: nodes, drawn: S, slots: 7 };
  keeper.takeWords(words, ctx);
  const e1 = await keeper.evaluate(ctx, CONTRACT);
  assert.ok(e1.reseated, e1.why);
  assert.equal(e1.reseated.H, 108);
  // the new seating N: its epoch 0 (scope 108) fails too; three of its members sign STALLED at tip 108 (no block since), naming three others
  const N = [...e1.reseated.seated.settlement].sort();
  const signers = N.slice(0, 3), gone = N.slice(4, 7);
  const words2 = signers.map((hex) => makeStalled({ anchor: ANCHOR, scope: 108, keyEpoch: 0, tip: 108, nodes: N, absent: gone, signer: hex },
    (d) => schnorr.sign(d, rounds[idxOf(hex)].identity.secret)));
  assert.equal(keeper.takeWords(words2, ctx), 3, 'the words of the reseated seating are taken');
  const tries = [];
  for (let pass = 0; pass < 3; pass++) { const e = await keeper.evaluate(ctx, CONTRACT); tries.push(e.reseated ? 'reseated' : e.why); }
  chain.tip = 120;   // later blocks change nothing: H is the words'
  { const e = await keeper.evaluate(ctx, CONTRACT); tries.push(e.reseated ? 'reseated' : e.why); }
  console.log(`  FACTS: first reseat at H ${e1.reseated.H}; second trigger's passes: ${tries.join(' | ')}; reseats held ${keeper.reseatsOf(ANCHOR).length}`);
  console.log(`  LOG: ${logs.map((s) => s.slice(0, 120)).join(" // ")}`);
  assert.equal(keeper.reseatsOf(ANCHOR).length, 2, 'the second triggered early reseat (same H) is dropped by the (anchor, h) key');
  assert.deepEqual([...keeper.latest(ANCHOR).seated.settlement].sort().some((k) => gone.includes(k)), false, 'the table still seats the members its words left out');
});
