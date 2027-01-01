// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// au1-file-u67: kanban #6183 ruled 2026-12-25 - of a FOREIGN census node's held grid a poster carries only values that equal the built-in shape
// (or the operator's settings); publicationRelays are never carried from a foreign grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import { dayTemplate, DUTY_TEMPLATE, NEXTBLOCK_SHAPE } from '../src/duty-poster.js';

const GID = 'c4'.repeat(32);
const ME = new Uint8Array(32).fill(1), FOREIGN = new Uint8Array(32).fill(2);
const nowMs = 20753 * 86400000 + 3600000;
// the creators set exactly as shapeCreators() builds it: this node and every census node
const creators = new Set([toHex(ME), toHex(FOREIGN)]);
const base = { seriesGrid: true, networkId: NETWORK_ID_TESTNET4, gameId: fromHex(GID), startTimeMs: BigInt(nowMs + 24 * 3600000),
  objectionWindowMs: 600000n, stakeMsat: 100000n, gameVerifySlots: 7, settlementSlots: 7, publicationRelays: ['wss://honest.example'] };
const honest = { ...base, creatorPubkey: ME };
// ONE census node's grid, starting one second after the honest one (the newest held)
const foreign = { ...base, creatorPubkey: FOREIGN, startTimeMs: base.startTimeMs + 1000n,
  gameVerifySlots: 2, settlementSlots: 2, publicationRelays: ['wss://one-node.example'] };
const shape = () => dayTemplate({ held: [honest, foreign], family: new Set([GID]), networkId: NETWORK_ID_TESTNET4, game: 'nextblock', relays: [], creators, nowMs }).contract;

test('au1-file-u67-1 one census node\'s grid does not lower the committee size of the next day the duty posts', () => {
  assert.equal(receiptsNeeded(2), 2, '2 slots is a shape the protocol takes (2-of-2)');
  const c = shape();
  assert.equal(c.settlementSlots ?? DUTY_TEMPLATE.settlementSlots, DUTY_TEMPLATE.settlementSlots, 'settlement slots carried from one node\'s grid');
  assert.equal(c.gameVerifySlots ?? DUTY_TEMPLATE.gameVerifySlots, DUTY_TEMPLATE.gameVerifySlots, 'verify slots carried from one node\'s grid');
});

test('au1-file-u67-2 one census node\'s relays are never carried into the next day', () => {
  const c = shape();
  assert.ok(!(c.publicationRelays || []).includes('wss://one-node.example'), `carried: ${JSON.stringify(c.publicationRelays)}`);
});

// NOBODY ATTACKS: the days other seats posted of Next Block, Up or Down and Orange Pill Run give the contract they gave before (`trusted` = every
// creator: the carrying as it was before #8455), in every field but the relays, which the operator's setting names in both.
const REST = { protocolVersion: 42, configHash: fromHex('0d'.repeat(32)), simCoreHash: fromHex('f8'.repeat(32)), custody: 'FEDERATION', stakeExpiryBlocks: 144,
  slashMinimumServed: 20, slashRemainder: 'SPLIT', censusConfirmations: 6, randomnessRule: 'bitcoin-block-hash', bondMinSats: 50000n, blockTicks: 4920,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [], startDeadlineTicks: 900 };
const LINES = [
  ['nextblock', { ...NEXTBLOCK_SHAPE, stakeMsat: 1000000n }, { resultType: 1, minScore: 1, runTicksMax: 10800, rankNumerator: 3, rankDenominator: 4, duty: [{ kind: 1, stakesSat: [1000] }] }],
  ['nextblock-s1', { ...NEXTBLOCK_SHAPE, stakeMsat: 0n }, { resultType: 1, minScore: 1, runTicksMax: 10800, rankNumerator: 3, rankDenominator: 4, duty: [{ kind: 1, stakesSat: [1000] }, { kind: 1, stakesSat: [0] }] }],
  ['updown', {}, { resultType: 2, duty: [{ kind: 1, stakesSat: [100] }] }],
  ['orange-pill-run', { stakeMsat: 0n, blockTicks: 18000, minScore: 7, rankNumerator: 1, rankDenominator: 2 }, { resultType: 1, minScore: 7, runTicksMax: 18000, rankNumerator: 1, rankDenominator: 2, duty: [{ kind: DUTY_KIND.DAY, runTicks: 18000, stakesSat: [0] }] }],
];
for (const [game, own, manifest] of LINES) test(`#8455 nobody attacks: ${game} is posted tomorrow as before, and one odd grid changes nothing`, () => {
  const day = { ...base, ...REST, ...own, creatorPubkey: FOREIGN };
  const ask = (held, over = {}) => dayTemplate({ held, family: new Set([GID]), networkId: NETWORK_ID_TESTNET4, game, relays: ['https://r.example'], creators, trusted: new Set([toHex(ME)]), manifestOf: () => manifest, nowMs, ...over });
  const before = ask([day], { trusted: creators }), after = ask([day]);
  assert.equal(after.from, 'held'); assert.equal(after.foreign, true); assert.deepEqual(after.refused, []);
  assert.deepEqual(after.contract, before.contract);
  for (const [k, v] of Object.entries({ gameVerifySlots: 2, settlementSlots: 2, bondMinSats: 1n, blockTicks: 61, stakeMsat: 777000n, minScore: 99999999, censusConfirmations: 1, nodes: ['x'] })) {
    const got = ask([day, { ...day, startTimeMs: day.startTimeMs + 1000n, [k]: v }]);
    assert.deepEqual(got.contract, before.contract, k); assert.deepEqual(got.refused.map((x) => x.differs), [[k]]);
    assert.equal(ask([{ ...day, [k]: v }]).from, 'built-in', k);
  }
});
