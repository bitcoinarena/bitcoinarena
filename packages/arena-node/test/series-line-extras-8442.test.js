// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8442: what stands beside a series' id in a posted line (cut, nodes) never keeps a seat from writing its rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { seriesLineOf, parseSeriesLine } from '../src/series-line.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const START = BigInt(NOW) + 3600000n + 123n;
const gridOf = (nodes, over = {}) => ({
  protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.at(-1),
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: START, entryCloseMs: START + 80000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n,
  bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
  seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 225, ...over,
});

test('#8442 a stranger\'s copy of a funded grid line with padded nodes does not stop the seat writing its rounds', async () => {
  const dir = mkdtempSync(join(tmpdir(), ''));
  const gridFile = join(dir, 'node.db.grid-series');
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const line = seriesLineOf(gridOf(nodes), encodeRoundContract);
  const honest = parseSeriesLine(line);
  const padded = parseSeriesLine(seriesLineOf({ ...honest, nodes: Array.from({ length: 12 }, (_, i) => b32(20 + i)) }, encodeRoundContract));
  assert.equal(toHex(seriesId(padded)), toHex(seriesId(honest)), 'the padded line names the same published series');
  const named = new Set([toHex(seriesId(honest))]);
  const funded = ({ kind, contract }) => (kind === 'series' ? named.has(toHex(contract.seriesIdBytes)) : true);
  const s = await serve(openStore(join(dir, 'node.db')), { plugins: HOSTED, port: 0, funded, roundClock: () => NOW, gridSeriesFile: gridFile });
  try {
    const url = `http://127.0.0.1:${s.port}`;
    const post = async (body) => { const r = await fetch(`${url}/series`, { method: 'POST', body }); return `${r.status} ${await r.text()}`; };
    const a = await post(seriesLineOf(padded, encodeRoundContract));      // the stranger first
    await new Promise((r) => setTimeout(r, 500));
    const b = await post(line);                                           // then the poster's own line
    await new Promise((r) => setTimeout(r, 500));
    console.log('# padded:', a.slice(0, 160));
    console.log('# honest:', b.slice(0, 160));
    console.log('# kept lines:', existsSync(gridFile) ? readFileSync(gridFile, 'utf8').split('\n').filter(Boolean).length : 0);
    assert.ok(s.round.get(Buffer.from(roundId(seriesRound(honest, 0)))), 'round 0 of the honest grid is written on this seat');
  } finally { await s.close(); }
});

test('#8442 a stranger\'s copy of a funded grid line with cut=0 does not stop the seat writing its rounds', async () => {
  const dir = mkdtempSync(join(tmpdir(), ''));
  const gridFile = join(dir, 'node.db.grid-series');
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const line = seriesLineOf(gridOf(nodes), encodeRoundContract);
  const honest = parseSeriesLine(line);
  const named = new Set([toHex(seriesId(honest))]);                     // the operator names the series id, which is public
  const funded = ({ kind, contract }) => (kind === 'series' ? named.has(toHex(contract.seriesIdBytes)) : true);
  const s = await serve(openStore(join(dir, 'node.db')), { plugins: HOSTED, port: 0, funded, roundClock: () => NOW, gridSeriesFile: gridFile });
  try {
    const url = `http://127.0.0.1:${s.port}`;
    const post = async (body) => { const r = await fetch(`${url}/series`, { method: 'POST', body }); return `${r.status} ${await r.text()}`; };
    const a = await post(`${line} cut=0`);                              // the stranger first
    await new Promise((r) => setTimeout(r, 500));
    const b = await post(line);                                         // then the poster's own line
    await new Promise((r) => setTimeout(r, 500));
    console.log('# cut=0:', a.slice(0, 160));
    console.log('# honest:', b.slice(0, 160));
    assert.ok(s.round.get(Buffer.from(roundId(seriesRound(honest, 0)))), 'round 0 of the honest grid is written on this seat');
  } finally { await s.close(); }
});
