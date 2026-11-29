// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FREE SERIES IS FUNDED BY ITS CONFIRMED PUBLICATION (kanban #4031, spec §25A.4 "a round is funded when its publication is confirmed - for
// every round"; rulings 12010 on #3986 and 12090 on #3990): on the #3990b devnet the duty poster published the Orange Pill Run day round 8
// days in a row and all seven seats refused it, "this node stores nothing for a series nobody has funded" - a stake-0 series was taken only
// where its operator ran it (the 1.9 Daily's rule, retired by §25A.4). Now: published on the seat's own chain -> taken, pushed or pulled,
// and an entry into a free round of it is not refused as unfunded. Not published -> 402, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { seriesLineOf } from '../src/series-line.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { encodeRoundContract, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesPublicationOutput, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const START = BigInt(NOW) + 3600000n + 123n;
const gridOf = (over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: START, entryCloseMs: START + 80000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n,
  bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(7), b32(8)],
  seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 225, ...over,
});
function rawTx(outputs) {
  const b = [];
  const u32 = (n) => b.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); b.push(1, ...b32(1)); u32(0); b.push(0); u32(0xffffffff);
  b.push(outputs.length);
  for (const [sats, script] of outputs) { let v = BigInt(sats); for (let i = 0; i < 8; i++) { b.push(Number(v & 255n)); v >>= 8n; } b.push(script.length, ...script); }
  u32(0);
  return Uint8Array.from(b);
}
const block = (sid) => ({ header: new Uint8Array(80), transactions: [rawTx([[0, [...seriesPublicationOutput(sid).script]], [1000, [0x00, 0x14, ...new Array(20).fill(7)]]])] });
const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 200)); } };


const entryFor = (rid) => ({
  roundId: rid, playerPubkey: b32(5), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
  stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});

test('a free series published on the seat\'s own chain is taken (pushed), and its free round\'s entry is not refused as unfunded', async () => {
  const free = gridOf({ stakeMsat: 0n }), unpublished = gridOf({ stakeMsat: 0n, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS - 9n });
  const view = { firstHeight: 100, blocks: [block(seriesId(free))] };
  let now = NOW;
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => false, roundClock: () => now, chainFor: async () => view });
  try {
    const url = `http://127.0.0.1:${node.port}`;
    const no = await fetch(`${url}/series`, { method: 'POST', body: seriesLineOf(unpublished, encodeRoundContract) });
    assert.equal(no.status, 402, 'not published: refused as before');
    assert.match(await no.text(), /nobody has funded/);
    const r = await fetch(`${url}/series`, { method: 'POST', body: seriesLineOf(free, encodeRoundContract) });
    const said = await r.text();
    console.log(`  free series, published: ${r.status} ${said.slice(0, 100)}`);
    assert.equal(r.status, 200, said);
    const rid = roundId(seriesRound(free, 0));
    assert.ok(await until(async () => node.round.get(Buffer.from(rid))), 'round 0 of the free series written');
    now = Number(free.committeeTimeMs) + 60000;   // the entry window of round 0 is open
    const e = await fetch(`${url}/entry`, { method: 'POST', body: encodeEntryContract(entryFor(rid)) });
    const eSaid = await e.text();
    console.log(`  entry into its free round 0: ${e.status} ${eSaid.slice(0, 120)}`);
    assert.notEqual(e.status, 402, eSaid);
    assert.doesNotMatch(eSaid, /nobody has funded/);
  } finally { await node.close(); }
});

test('a free series is pulled from a seat that holds it once the node\'s own chain confirms its publication', async () => {
  const free = gridOf({ stakeMsat: 0n, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS - 3n });
  const view = { firstHeight: 100, blocks: [block(seriesId(free))] };
  const was = { first: process.env.ARENA_SERIES_PULL_FIRST_MS, every: process.env.ARENA_SERIES_PULL_MS };
  process.env.ARENA_SERIES_PULL_FIRST_MS = '100'; process.env.ARENA_SERIES_PULL_MS = '300';
  const seat = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => false, roundClock: () => NOW, chainFor: async () => view });
  let node = null;
  try {
    const seatUrl = `http://127.0.0.1:${seat.port}`;
    assert.equal((await fetch(`${seatUrl}/series`, { method: 'POST', body: seriesLineOf(free, encodeRoundContract) })).status, 200, 'the seat holds it');
    node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => false, roundClock: () => NOW, chainFor: async () => view, peers: [seatUrl] });
    const url = `http://127.0.0.1:${node.port}`;
    const got = await until(async () => (await (await fetch(`${url}/series`)).json()).series.some((x) => x.series === toHex(seriesId(free))));
    console.log(`  free series pulled: ${got ? 'held' : 'NOT held'}`);
    assert.ok(got, 'the node pulled the free series');
  } finally {
    if (node) await node.close();
    await seat.close();
    for (const [k, v] of [['ARENA_SERIES_PULL_FIRST_MS', was.first], ['ARENA_SERIES_PULL_MS', was.every]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
