// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6982 (§23A.10: one share by its weight): the census has one row per bond output and a guardian took one claim a row, so a node of four bonds stood four times on the
// liquidity list and was paid four shares. From LIQUIDITY_ONCE_EPOCH a list names a node once. Over server.js's own gatherLiquidity (liquidity-guardians-fixture.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as LS from '../../arena-protocol/src/liquidity-seating.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { world, src, FID, E, tipOf, ALL } from './liquidity-guardians-fixture.js';
import { nodeFeeTable, GAME_VERIFY, SETTLEMENT, GUARDIAN, LIQUIDITY } from '../../arena-protocol/src/fee.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

const points = (at) => LS.setLiquidityOnceForTests?.(at === null ? undefined : { regtest: at });
const NEVER = 1e9;
/** The world's census with four bond rows for the first provider and two for the second, one for every other seat. */
function bonds(w, rows = [4, 2]) { w.networkId = NETWORK_ID_REGTEST; w.entries = [...w.all, ...rows.flatMap((n, p) => Array(n - 1).fill(w.all[p]))]; return w; }
/** A list as "provider:weight" per row, in the rows' order by provider. */
const listOf = (w, list) => (list ? list.providers.map((p) => `${w.seats.findIndex((s) => s.hex === p.node)}:${p.weight}`).sort().join(' ') : null);
const own = (w, ep) => w.seats.map((s) => listOf(w, s.own.get(`${FID}:${ep}`)));
const standing = (w, ep) => w.seats.map((s) => listOf(w, s.standing.get(`${FID}:${ep}`)));
const PER_ROW = '0:600000 0:600000 0:600000 0:600000 1:800000 1:800000', ONCE = '0:600000 1:800000';
/** Every guardian's list of the epoch before stands; the epoch E has just ended. */
async function began(at) {
  points(at); const w = bonds(world()); await w.pass(ALL); await w.pass(ALL); w.tip = tipOf(E);
  return w;
}

test('#6982 a node of four bonds and one of two: the list names each once, so the split is by their weights', async () => {
  try {
    const w = await began(0); await w.pass(ALL); await w.pass(ALL);
    assert.deepEqual(own(w, E), ALL.map(() => ONCE)); assert.deepEqual(standing(w, E), ALL.map(() => ONCE));
    // the liquidity quarter goes by the rows' weights: 6 and 8 of 14, where the rows per bond gave 24 and 16 of 40
    const rows = w.seats[0].standing.get(`${FID}:${E}`).providers, total = rows.reduce((t, p) => t + BigInt(p.weight), 0n);
    assert.equal(total, 1400000n);
  } finally { points(null); }
});

test('#6982 nodes of one bond each: the same list as before', async () => {
  try {
    points(0); const a = world(); a.networkId = NETWORK_ID_REGTEST; await a.pass(ALL); await a.pass(ALL);
    points(NEVER); const b = world(); b.networkId = NETWORK_ID_REGTEST; await b.pass(ALL); await b.pass(ALL);
    assert.deepEqual(own(a, E - 1), own(b, E - 1)); assert.deepEqual(own(a, E - 1), ALL.map(() => ONCE));
    assert.equal(LS.liquiditySeatingHash(a.seats[0].own.get(`${FID}:${E - 1}`)).toString(), LS.liquiditySeatingHash(b.seats[0].own.get(`${FID}:${E - 1}`)).toString(), 'the same bytes');
  } finally { points(null); }
});

test('#6982 below the epoch a list is one row a census row, from it one a node', async () => {
  try {
    const w = await began(E); assert.deepEqual(standing(w, E - 1), ALL.map(() => PER_ROW), 'the epoch before the point: as an older guardian signs it');
    await w.pass(ALL); await w.pass(ALL);
    assert.deepEqual(standing(w, E), ALL.map(() => ONCE));
  } finally { points(null); }
});

/** The epoch E's list signed by `old` guardians of a build without the rule and by the others with it; then every guardian reads the others' signatures. */
async function mixed(old) {
  const w = await began(E);
  for (let round = 0; round < 3; round++) for (const i of ALL) { points(old.includes(i) ? NEVER : E); await w.pass([i]); }
  return w;
}
test('#6982 guardians of both builds: the list the threshold signed stands on every seat, and with neither at the threshold none stands', async () => {
  try {
    const five = await mixed([0, 1]); assert.deepEqual(standing(five, E), ALL.map(() => ONCE), 'five of seven on the new build');
    const none = await mixed([0, 1, 2]); assert.deepEqual(standing(none, E), ALL.map(() => null), 'four new, three old: no list');
    const old = await mixed([0, 1, 2, 3, 4]); assert.deepEqual(standing(old, E), ALL.map(() => PER_ROW), 'five old: the list as before');
  } finally { points(null); }
});

// testnet4's own point, 1176, and the list wait (#6981): a list is signed late, in the blocks of the next epoch, and is still its own epoch's list
test('#6982 testnet4: guardians of both builds sign the same list of epoch 1175, also when the wait has them sign it in the next epoch\'s blocks; the list of 1176 names a node once', async () => {
  assert.equal(LS.LIQUIDITY_ONCE_EPOCH?.testnet4, 1176);
  const old = [0, 1, 2];
  /** One pass of every guardian, each on its build: the point as written, or none. */
  const pass = async (w) => { for (const i of ALL) { LS.setLiquidityOnceForTests?.(old.includes(i) ? { testnet4: NEVER } : undefined); await w.pass([i]); } };
  try {
    const w = bonds(world()); w.networkId = NETWORK_ID_TESTNET4;
    w.tip = tipOf(1174); await pass(w); await pass(w);
    assert.deepEqual(standing(w, 1174), ALL.map(() => PER_ROW));
    w.tip = tipOf(1175); w.mute = (p) => p === 0; await pass(w);
    assert.deepEqual(own(w, 1175), ALL.map(() => null), 'they wait for the first provider');
    w.tip = LS.liquidityHoldUntil(1175); assert.equal(Math.floor(w.tip / 144), 1176, 'signed in the next epoch\'s blocks');
    await pass(w); await pass(w);
    assert.deepEqual(own(w, 1175), ALL.map(() => '1:800000 1:800000'), 'one row a census row, on both builds');
    assert.deepEqual(standing(w, 1175), ALL.map(() => '1:800000 1:800000'), 'all seven signed the same bytes');
    w.mute = () => false; w.tip = tipOf(1176); old.length = 0; await pass(w); await pass(w);
    assert.deepEqual(standing(w, 1176), ALL.map(() => ONCE));
  } finally { points(null); }
});

// a guardian keeps the one list it signed (kanban #2640): the fixture keeps it over a restart, as the store does ('liquidity-own', read at the seat's start)
test('#6982 a list signed on the old build is kept over a restart onto the new one, at the start epoch and past it, and counts as an old one', async () => {
  try {
    for (const ep of [E, E + 1]) {
      for (const [old, stands] of [[[0, 1, 2, 3, 4], PER_ROW], [[0, 1, 2, 3], null]]) {
        const w = await began(E);                                    // the point is E; the lists of the epoch before stand, one row a census row
        if (ep > E) { await w.pass(ALL); await w.pass(ALL); }
        w.tip = tipOf(ep);
        points(NEVER); for (const i of old) await w.pass([i]);       // these sign on a build without the rule
        for (const i of ALL) w.start(w.seats[i]);                    // every guardian starts again, on the new build
        points(E); await w.pass(ALL); await w.pass(ALL);
        assert.deepEqual(own(w, ep), ALL.map((i) => (old.includes(i) ? PER_ROW : ONCE)), `epoch ${ep}: the kept lists are not signed again`);
        assert.deepEqual(standing(w, ep), ALL.map(() => stands), `epoch ${ep}: ${old.length} kept old lists`);
      }
    }
  } finally { points(null); }
});

// the settlement takes the standing list as it stands (server.js, fee.js: unchanged by #6982), so seats of both builds make one table from one list
test('#6982 the fee table from one standing list is the same on an old and a new seat; from the two kinds of list it splits 60/40 and by weight', () => {
  // the line of server.js that turns a standing list into the settlement's liquidity pool and weights, as a seat runs it
  const line = /if \(ls\) \{ (liquidity = ls\.providers[^\n]*) \}\n/.exec(src)[1];
  const taken = new Function('ls', 'fromHex', `let liquidity, liquidityWeights; ${line} return { liquidity, liquidityWeights };`);
  const b32 = (n) => new Uint8Array(32).fill(n), seven = (from) => Array.from({ length: 7 }, (_, i) => b32(from + i));
  const game = seven(0x21), settle = seven(0x31), guardians = seven(0x41), A = 'a1'.repeat(32), B = 'b2'.repeat(32);
  const contract = { protocolVersion: 16, networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(1),
    startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
    stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3,
    rankDenominator: 4, nodes: [...game, ...settle] };
  const entries = ['DELIVERED', 'FAILED', 'FORFEIT', 'DELIVERED'].map((outcome, i) => ({ pubkey: b32(0xa1 + i), outcome, score: 500, stakeMsat: 100000n }));
  const tableOf = (rows) => {
    const { liquidity, liquidityWeights } = taken({ providers: rows.map(([node, weight]) => ({ node, weight })) }, fromHex);
    const eligible = new Set([...game, ...settle, ...guardians, ...liquidity].map(toHex));
    const t = nodeFeeTable({ contract, entries, pools: { [GAME_VERIFY]: game, [SETTLEMENT]: settle, [GUARDIAN]: guardians, [LIQUIDITY]: liquidity }, eligible, weights: { [LIQUIDITY]: liquidityWeights } });
    return [...t.signerNodes].map(([k, v]) => `${k} ${v}`).sort();
  };
  const paid = (table, node) => BigInt((table.find((x) => x.startsWith(`${LIQUIDITY}:${node} `)) || ' 0').split(' ')[1]);
  const perRow = [[A, '600000'], [A, '600000'], [A, '600000'], [A, '600000'], [B, '800000'], [B, '800000']], once = [[A, '600000'], [B, '800000']];
  try {
    for (const rows of [perRow, once]) { points(NEVER); const older = tableOf(rows); points(0); assert.deepEqual(tableOf(rows), older, 'one list, one table'); }
    const before = tableOf(perRow), after = tableOf(once);           // the fee is 20,000 msat, the liquidity quarter 5,000
    assert.deepEqual([paid(before, A), paid(before, B)], [3000n, 2000n], 'a row a bond: 60 to 40');
    assert.equal(paid(after, A) + paid(after, B), 5000n);
    assert.ok(paid(after, A) >= 2142n && paid(after, A) <= 2143n, `one row a node: 6 of 14, ${paid(after, A)}`);
  } finally { points(null); }
});
