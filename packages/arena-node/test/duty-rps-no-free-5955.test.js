// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5955 (owner 2026-12-19: no free Rock Paper Scissors): the day's grid and the on-demand tables of Rock Paper Scissors are posted without the
// free stake its manifest names; every other game keeps the stakes it names; and the daily play test asks for no free Rock Paper Scissors round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import { createGridBase } from '../src/duty-day.js';
import { dayTemplate } from '../src/duty-poster.js';
import { STEPS } from '../tools/playtest/daily.mjs';

const DEV = 'ab'.repeat(32);
const id = (n) => toHex(new Uint8Array(32).fill(n));
const core = { hash: fromHex(id(0x7d)), configs: [fromHex(id(0x21))] };
const DUTY = [{ kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, entryMs: 80000n, lateJoinMs: 0, players: 2, stakesSat: [0n, 100n], perDay: 1440 }];

/** The template the duty's grid base reads for a listed table game `name` (its manifest names a free and a 100 sat table). */
async function templateOfGame(key, name) {
  const v = { id: id(15), manifest: { gameName: name, gameDevPubkey: fromHex(DEV), version: 15, resultType: 3, cores: [core], minScore: 2, players: 2, runTicksMax: 10800,
    rankNumerator: 3, rankDenominator: 4, requiredProtocolVersion: 40, duty: DUTY } };
  const hdr = new Uint8Array(80);
  const entries = Array.from({ length: 10 }, (_, i) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), bondSats: 1_000_000n, roles: ['game', 'verify', 'settlement'],
    hostedGames: [fromHex(v.id)], advert: { protocolVersions: [27, 33, 40] } }));
  const family = key === 'rps' ? null : { name, dev: DEV, shapeIndex: 0 };
  const gb = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : 'aa'.repeat(32)), censusEntriesAt: async () => entries,
    contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }), catalogSeats: async () => ['http://s1'], chainSeats: async () => [], localCount: 0,
    devOf: { rps: DEV }, donationSetAt: () => new Uint8Array(32), decode: () => v.manifest, idOf: () => fromHex(v.id), manifestSigned: () => true,
    blockHashOf: () => hdr, templateOf: () => family, rpsBase: { blockTicks: 301, startDeadlineTicks: 150 },
    fetchFn: async () => ({ ok: true, json: async () => ({ games: [{ id: v.id, manifest: v.id }] }) }) });
  const got = await gb.newestFields(key, { censusHeight: 1994, slot: 1 });
  assert.equal(got.ok, true, got.why);
  return got.template;
}

test('#5955 Rock Paper Scissors: the day\'s tables are the paid ones only', async () => {
  assert.deepEqual((await templateOfGame('rps', 'rock-paper-scissors')).stakesSat, [100n]);
});

test('#5955 another table game keeps the free table its manifest names', async () => {
  assert.deepEqual((await templateOfGame(`t-stacker-${DEV.slice(0, 16)}`, 'stacker')).stakesSat, [0n, 100n]);
});

test('#5955 the daily play test asks for no free Rock Paper Scissors round (#8439: for none at all)', () => {
  assert.ok(!STEPS.some((s) => s[0] === 'rps-free'));
  assert.ok(!STEPS.some((s) => s[0].startsWith('rps')));   // kanban #8439: out of every automatic test
});

test('#5955 the legacy day takes no free held series as its template: the paid one before it, else the built-in paid shape', () => {
  const series = (startTimeMs, stakeMsat) => ({ seriesGrid: true, networkId: NETWORK_ID_TESTNET4, gameId: fromHex(id(15)), startTimeMs, stakeMsat, protocolVersion: 33 });
  const family = new Set([id(15)]);
  const both = dayTemplate({ held: [series(9n, 0n), series(5n, 200000n)], family, networkId: NETWORK_ID_TESTNET4, game: 'rps', relays: [] });
  assert.deepEqual([both.from, both.contract.stakeMsat], ['held', 200000n]);
  const freeOnly = dayTemplate({ held: [series(9n, 0n)], family, networkId: NETWORK_ID_TESTNET4, game: 'rps', relays: [] });
  assert.deepEqual([freeOnly.from, freeOnly.contract.stakeMsat], ['built-in', 100000n]);
  // another game's free series is carried on as before
  assert.equal(dayTemplate({ held: [series(9n, 0n)], family, networkId: NETWORK_ID_TESTNET4, game: 'nextblock', relays: [] }).from, 'held');
});
