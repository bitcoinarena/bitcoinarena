// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8593: a grid series needs a second between two rounds; with 1 ms the writer walked millions of rounds on every pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { seriesLineOf } from '../src/series-line.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { GRID_SERIES_LEAD_MIN_MS, seriesLeadIsValid } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const START = BigInt(NOW) + 3600000n + 123n;

test('#8593: a grid with a 1 ms period is refused, not written round by round', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'au1-grid-'));
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const t = {
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: START, entryCloseMs: START + 80000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
    federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n,
    bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
    // 3,000 rounds 1 ms apart (kept small for the test; 86,400,000 pass the same rule)
    seriesGrid: true, seriesPeriodMs: 1n, seriesCount: 3000,
  };
  const s = await serve(openStore(join(dir, 'node.db')), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: join(dir, 'g') });
  try {
    const url = `http://127.0.0.1:${s.port}`;
    const r = await fetch(`${url}/series`, { method: 'POST', body: seriesLineOf(t, encodeRoundContract) });
    const body = await r.text();
    await new Promise((res) => setTimeout(res, 1500));
    const rows = s.round.db.prepare('SELECT COUNT(*) AS n FROM rounds').get().n;
    console.log(`door ${r.status} ${body} - rounds written: ${rows}`);
    assert.notEqual(r.status, 200, `a 1 ms grid was taken: ${body}; ${rows} rounds written`);
    assert.match(body, /at least 1000 ms between two rounds/); assert.equal(rows, 0);
    assert.equal(seriesLeadIsValid({ ...t, seriesPeriodMs: 999n, seriesCount: 10 }).ok, false);
    for (const p of [1000n, 8000n, 60000n]) { const v = seriesLeadIsValid({ ...t, seriesPeriodMs: p, seriesCount: 10 }); assert.equal(v.ok, true, `${p}: ${v.why}`); }
  } finally { await s.close(); }
});
