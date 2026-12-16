// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 (long-running state): the lobby's kept contracts (lobby.js CONTRACTS) and its unreadable-round marks (UNREADABLE) have no
// bound. One seat of the page's node list makes up 32 new round ids on every lobby read (a contract hashes to its id, so any contract it
// serves is "valid"; or junk ids that fail): an open player page keeps every one for good - join.js keeps the same contracts at most
// ROUNDS_KEPT_MAX (2000), the lobby's own map never forgets. Safe behaviour: the lobby's kept maps are bounded too (a contract read
// ROUNDS_KEPT_MAX+ rounds ago is fetched again; an unreadable mark older than UNREADABLE_MS is forgotten, not kept forever).
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { fetchLobby, UNREADABLE_MS } from '../src/lobby.js';
import { ROUNDS_KEPT_MAX } from '../src/join.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1789200000000;
const contractAt = (committeeTimeMs) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
  gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: committeeTimeMs + MIN_ENTRY_WINDOW_MS, entryCloseMs: committeeTimeMs + MIN_ENTRY_WINDOW_MS + 120000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(7), b32(8)],
});

test('one seat\'s made-up rounds: the lobby keeps their contracts at most ROUNDS_KEPT_MAX, like join.js', async () => {
  const bytesOf = new Map();
  let serial = 0;
  const mint = () => { const c = contractAt(BigInt(NOW) - 86400000n - BigInt(++serial) * 1000n); const b = encodeRoundContract(c); const id = toHex(roundId(c)); bytesOf.set(id, b); return id; };
  let listing = [];
  const asks = new Map();
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('/rounds?')) return new Response(JSON.stringify({ node: 'cd'.repeat(32), nowMs: NOW, rounds: listing.map((id) => ({ id, entryCloseMs: 1 })) }));
    const m = /\/round\?id=([0-9a-f]{64})/.exec(u);
    if (m) { asks.set(m[1], (asks.get(m[1]) || 0) + 1); const b = bytesOf.get(m[1]); return b ? new Response(b) : new Response('no', { status: 404 }); }
    return new Response('no', { status: 404 });
  };
  const nodes = ['http://evil.example'];
  const first = mint();
  listing = [first];
  await fetchLobby({ nodes, fetcher, verify: () => true, nowMs: NOW });
  assert.equal(asks.get(first), 1);
  const reads = Math.ceil((ROUNDS_KEPT_MAX + 200) / 32);
  const heap0 = process.memoryUsage().heapUsed;
  for (let i = 0; i < reads; i++) {
    listing = Array.from({ length: 32 }, mint);
    await fetchLobby({ nodes, fetcher, verify: () => true, nowMs: NOW + i });
  }
  globalThis.gc && globalThis.gc();
  const heap1 = process.memoryUsage().heapUsed;
  console.log(`made-up rounds kept by the lobby: ${serial}, heap +${((heap1 - heap0) / 1e6).toFixed(1)} MB`);
  listing = [first];
  await fetchLobby({ nodes, fetcher, verify: () => true, nowMs: NOW + reads + 1 });
  assert.ok(asks.get(first) > 1, `the first made-up round's contract is still kept by the lobby after ${serial} other made-up rounds (join.js keeps ${ROUNDS_KEPT_MAX}): CONTRACTS has no bound`);
});

test('junk round ids: an UNREADABLE mark is not kept past UNREADABLE_MS forever', async () => {
  let listing = [];
  let n = 0;
  const id = () => (++n).toString(16).padStart(64, 'e');
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('/rounds?')) return new Response(JSON.stringify({ node: 'cd'.repeat(32), nowMs: NOW, rounds: listing.map((x) => ({ id: x, entryCloseMs: 1 })) }));
    return new Response('no', { status: 404 });
  };
  const nodes = ['http://evil.example'];
  const T0 = NOW + 10_000_000;
  const all = [];
  for (let i = 0; i < 100; i++) { listing = Array.from({ length: 32 }, id); all.push(...listing); await fetchLobby({ nodes, fetcher, verify: () => true, nowMs: T0 + i * 1000 }); }
  // a day later the same ids are listed once more (the cheapest way to look into UNREADABLE: the read's own `why.unreadable` count)
  listing = all;
  const later = await fetchLobby({ nodes, fetcher, verify: () => true, nowMs: T0 + 86400000 });
  // after the read, at most the 32 ids this read itself just asked are fresh marks; every other one is a day old
  assert.ok(later.why.unreadable <= 32, `${later.why.unreadable} junk ids marked unreadable a day ago are still held in the lobby's UNREADABLE map (${UNREADABLE_MS} ms is their only use)`);
});
