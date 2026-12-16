// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TESTNET4 LATE DAY (kanban #4911, owner decision 2026-12-14 ~10:55Z: "Mach es dass es heute läuft"): on testnet4 a day round may start on a
// whole hour after 00:00 UTC and run to the next UTC midnight (1 h to 24 h); its entry close is the day's rule, its level the UTC day before the
// day it runs in. Mainnet and regtest: unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract, decodeRoundContract } from '../src/contracts.js';
import { roundEndMs, startDeadlineOf } from '../src/first-mark.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../src/genesis-ids.js';
import { levelDayOf } from '../src/day-level.js';
import { DUTY_KIND } from '../src/manifest-info.js';
import { dayRoundOf, dayEntryCloseMs, levelDayOfRound, DAY_ROUND_MS } from '../src/day-round.js';

// the game's day shape as Orange Pill Run's manifest names it (dayRoundOf reads the manifest's DAY duty shape alone)
const b32 = (n) => new Uint8Array(32).fill(n);
const M = { gameName: 'orange-pill-run', duty: [{ kind: DUTY_KIND.DAY, runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: b32(0x1e) }] };
const H = 3600000n;
const DAY = 1797206400000n;   // 2026-12-14 00:00:00 UTC
const MAINNETISH = b32(0x77);  // no test network: every rule of mainnet

/** A day round of the test manifest from `startMs` to `endMs` on `networkId`, its entry close the day's rule. */
function lateContract({ startMs, endMs = DAY + DAY_ROUND_MS, networkId = NETWORK_ID_TESTNET4, ...over }) {
  const c = { protocolVersion: 41, networkId, gameId: b32(0xc4), configHash: b32(0xc0), simCoreHash: b32(0xc1),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: startMs - H, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], ...over };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs: endMs - startMs, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}
const why = (c) => (dayRoundOf(c, M) || {}).why || '';

test('#4911 testnet4: a day round from 13:00 UTC to midnight is the day\'s round - its entry close the day\'s rule, its level the day before', () => {
  const c = lateContract({ startMs: DAY + 13n * H });
  const d = dayRoundOf(c, M);
  assert.equal(d && d.ok, true, why(c));
  assert.equal(d.day.startMs, DAY + 13n * H);
  assert.equal(d.day.endMs, DAY + DAY_ROUND_MS, 'it ends at the UTC midnight');
  assert.equal(roundEndMs(c), DAY + DAY_ROUND_MS, 'every seat closes it at the day\'s end');
  assert.equal(d.day.dayMs, 11n * H);
  assert.equal(d.day.late, true);
  assert.equal(d.day.entryOpenMs, DAY + 13n * H + 600000n, 'entries open at start + entry_open_after_s');
  assert.equal(d.day.voidAfterMs, DAY + 14n * H, 'VOID with no level by start + 3,600 s');
  assert.equal(levelDayOfRound(d.day), levelDayOf(DAY), 'the level of the UTC day before: the same as the day\'s 00:00 round');
  assert.equal(levelDayOfRound(d.day), Number(DAY / 1000n) - 86400);
  // the bytes ride
  assert.deepEqual(dayRoundOf(decodeRoundContract(encodeRoundContract(c)), M).day, d.day);
  // 23:00 to midnight (1 h) is one too
  assert.equal(dayRoundOf(lateContract({ startMs: DAY + 23n * H }), M).ok, true);
});

test('#4911 testnet4: the UTC day as before; a late day not on a whole hour, not ending at midnight, or its entry close off the rule is refused', () => {
  const full = dayRoundOf(lateContract({ startMs: DAY }), M);
  assert.equal(full.ok, true);
  assert.equal(full.day.late, false);
  assert.equal(levelDayOfRound(full.day), levelDayOf(DAY));
  assert.match(why(lateContract({ startMs: DAY + 13n * H + 1800000n })), /86,400 s|00:00:00 UTC/, 'starts at 13:30');
  assert.match(why(lateContract({ startMs: DAY + 13n * H, endMs: DAY + 23n * H })), /86,400 s|00:00:00 UTC/, 'ends at 23:00');
  assert.match(why(lateContract({ startMs: DAY + 13n * H, endMs: DAY + DAY_ROUND_MS + 12n * H })), /86,400 s|00:00:00 UTC/, 'runs past midnight to noon');
  assert.match(why({ ...lateContract({ startMs: DAY + 13n * H }), entryCloseMs: DAY + 22n * H }), /86,400 s|entry closes at round_end/, 'entry close not the rule (its round_end is then no midnight)');
});

test('#4911 mainnet and regtest: unchanged - the same late day is refused', () => {
  assert.match(why(lateContract({ startMs: DAY + 13n * H, networkId: MAINNETISH })), /86,400 s/);
  assert.match(why(lateContract({ startMs: DAY + 13n * H, networkId: NETWORK_ID_REGTEST })), /86,400 s|00:00:00 UTC/);
  // a regtest devnet's short day stays what it was (a divisor of the day, on its grid)
  assert.equal(dayRoundOf(lateContract({ startMs: DAY + 12n * H, endMs: DAY + 18n * H, networkId: NETWORK_ID_REGTEST }), M).ok, true);
  assert.equal(dayRoundOf(lateContract({ startMs: DAY, networkId: MAINNETISH }), M).ok, true, 'mainnet\'s UTC day');
});
