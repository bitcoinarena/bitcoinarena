// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4784 (seat 6 restarted 2026-12-12 06:32Z): a starting seat's first GET /games held the event loop 30,988 ms - gameLive's first
// index read four days of round contracts (~180,000 on a testnet4 seat) in one turn, and the seat answered nothing (/identity included)
// while its accept queue filled. The index is built in pages with the loop free between them (warm), and a listing asked meanwhile is
// answered from what is indexed so far instead of building it all in its own turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { gameLive } from '../src/game-live.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contract = (startMs, k) => ({
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: BigInt(startMs), entryCloseMs: BigInt(startMs + 45000), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000 + k, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
});

test('#4784 the first index is built in pages with the loop free between them; a listing meanwhile does not build it', async () => {
  const now = 1000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  for (let k = 0; k < 10; k++) r.open(contract(now + 100000, k));          // ten rounds live now
  const live = gameLive(r, { nowMs: () => now, pageRows: 3 });
  assert.equal(typeof live.warm, 'function', 'the index can be warmed off the asker\'s turn');
  const warming = live.warm();
  // asked while warming: answered at once from what is indexed (the first page at most), never the whole index in this turn
  const early = (live()[toHex(NEXTBLOCK_GAME_ID)] || { rounds: 0 }).rounds;
  assert.ok(early < 10, `a listing while warming built the whole index in its own turn (${early})`);
  await warming;
  // warmed: the counts are whole (the kept answer from the early ask is not reused)
  const later = gameLive(r, { nowMs: () => now, pageRows: 3 }); await later.warm();
  assert.equal(later()[toHex(NEXTBLOCK_GAME_ID)].rounds, 10);
});

test('#4784 warm yields to the loop between pages', async () => {
  const now = 1000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  for (let k = 0; k < 9; k++) r.open(contract(now + 100000, k));
  const live = gameLive(r, { nowMs: () => now, pageRows: 3 });
  let ran = false;
  const w = live.warm();
  setImmediate(() => { ran = true; });
  await w;
  assert.ok(ran, 'another task ran while the index was warmed');
  assert.equal(live()[toHex(NEXTBLOCK_GAME_ID)].rounds, 9);
});

test('#4784 without warm the index is built on the first ask as before', () => {
  const now = 1000000;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  for (let k = 0; k < 7; k++) r.open(contract(now + 100000, k));
  assert.equal(gameLive(r, { nowMs: () => now, pageRows: 3 })()[toHex(NEXTBLOCK_GAME_ID)].rounds, 7);
});
