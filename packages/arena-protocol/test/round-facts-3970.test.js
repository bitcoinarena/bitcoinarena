// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A 2.0 GAME'S ROUND FACTS ARE ITS SIGNED MANIFEST'S (kanban #3970, left open by #3966 comment 12035): tableAnchorOf and the shared world
// (seed.js through sharedWorldOf) read the held manifest's entry - its roundFacts at protocol 40 - and the frozen legacy table only for a game
// whose manifest is not held here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../src/hash.js';
import { tableAnchorOf, sharedWorldOf } from '../src/known-game.js';
import { holdManifest, clearHeldGames } from '../src/game-registry.js';
import { gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../src/manifest.js';
import { TWO_ZERO_VERSION } from '../src/constants.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const BASE = { gameDevPubkey: b32(0x44), version: 1, parentManifestId: NO_PARENT, cores: [{ hash: b32(1), configs: [b32(0x10), b32(0x20)] }], roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, clients: [b32(0xc1)], gameDonationSetId: b32(0xd0), requiredProtocolVersion: TWO_ZERO_VERSION,
  signature: new Uint8Array(64) };
const TABLE = { ...BASE, gameName: 'duel', resultType: RESULT_TYPE.HEAD_TO_HEAD, players: 2, moveCount: 3, revealWindowMs: 10000n, runTicksMax: 0, minScore: 2, roundFacts: { sharedWorld: [], seatsPerTable: 2 } };
const WORLD = { ...BASE, gameName: 'world', resultType: RESULT_TYPE.REPLAY, runTicksMax: 10800, minScore: 1, roundFacts: { sharedWorld: [b32(0x20)], seatsPerTable: 0 } };
const round = (gameId, protocolVersion = 40) => ({ seriesId: b32(3), roundIndex: 0, protocolVersion, gameId });

test('a held protocol-40 manifest\'s seats per table and shared world decide - no frozen table by id', () => {
  clearHeldGames();
  const tid = gameIdOf(TABLE), wid = gameIdOf(WORLD);
  assert.equal(tableAnchorOf(round(tid)), null, 'not held yet: nothing says it is a table');
  assert.deepEqual(sharedWorldOf(wid), []);
  holdManifest(TABLE); holdManifest(WORLD);
  const a = tableAnchorOf(round(tid));
  assert.ok(a && a.first, 'a table of the held 2.0 game is anchored by its round 0');
  assert.equal(tableAnchorOf(round(wid)), null, 'a replayed game is no table');
  assert.deepEqual(sharedWorldOf(wid), [toHex(b32(0x20))]);
  assert.deepEqual(sharedWorldOf(tid), []);
  clearHeldGames();
});

test('a game whose manifest is not held keeps the legacy table, as before', () => {
  clearHeldGames();
  const v14 = fromHex('045c0d33570f564a5b1a1fa08774e580bce44f9877204d4423703a67920c94da');
  assert.ok(tableAnchorOf(round(v14, 33)), 'RPS v14 by the frozen table');
  assert.deepEqual(sharedWorldOf(fromHex('bb29d4291673b4bd019216bc8da4d749ef3996e6184aa5d1f68a4feea3b0ed8c')), ['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']);
});
