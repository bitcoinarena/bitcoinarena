// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SERIES OF A GAME THIS NODE DOES NOT HOST, SHORTER THAN A DAY (kanban #4047): a seat whose series/grid file names
// a tail (seriesCount < 960) of a game it does not host starts, says the series by name and skips it; every round the
// series derives is refused by the game. Before the fix refuseSeries derived rounds 0 .. 959 and round <count> threw
// ("round 907 is outside the series' 0 .. 906") out of serve: the seat crash-looped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, TRUCK_BEFORE_FORK_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { GENESIS_CONFIG_HASH, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_TESTNET4 } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesIndexAt, seriesRound, seriesLeadIsValid } from '../../arena-protocol/src/series.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const UNHOSTED = b32(0x47);
const base = (nodes) => ({
  networkId: NETWORK_ID_TESTNET4, configHash: GENESIS_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: fromHex(TRUCK_BEFORE_FORK_HASH), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_TESTNET4.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n,
  bondMinSats: 50000n, blockTicks: 10800, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

test('#4047: a 600-round series of a game not hosted here is skipped by name at start, not a crash; its rounds are refused by the game', async () => {
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const k = seriesIndexAt(NETWORK_ID_TESTNET4, Date.UTC(2026, 9, 2));
  const day = seriesTemplate(base(nodes), k);
  const first = seriesRound(day, 360).startTimeMs;
  const tail = { ...day, seriesCount: 600, startTimeMs: first, entryCloseMs: first, committeeTimeMs: first - 12n * 3600000n,
    gameId: UNHOSTED, simCoreHash: TRUCK_CORE_HASH, configHash: TRUCK_V3_CONFIG_HASH, blockTicks: 4920 };
  assert.equal(seriesLeadIsValid(tail).ok, true, seriesLeadIsValid(tail).why);
  const said = [];
  const err = console.error;
  console.error = (...a) => { said.push(a.join(' ')); };
  let s;
  try {
    s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => Number(first) - 600000,
      series: [tail], donationSets: [TEST_DONATION_SET_TESTNET4] });
  } finally { console.error = err; }
  try {
    assert.ok(said.some((l) => l.includes(`not written: this node does not host game ${toHex(UNHOSTED).slice(0, 16)}`)), `not said by name: ${said.join(' | ')}`);
    for (const i of [0, 599]) {
      const r = await fetch(`http://127.0.0.1:${s.port}/round`, { method: 'POST', body: encodeRoundContract(seriesRound(tail, i)) });
      const why = await r.text();
      assert.notEqual(r.status, 202, `round ${i} of the unhosted series was taken`);
      assert.match(why, /does not host game/, `round ${i}: ${why}`);
    }
  } finally { await s.close(); }
});
