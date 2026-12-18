// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE OP_RETURN OF AT MOST 83 BYTES PER POSTING (kanban #5161). Before Bitcoin Core 30 a transaction is standard only with at most one
// OP_RETURN output whose script is at most 83 bytes (-datacarriersize; 80 bytes of payload). Miners on that policy skip anything else at any
// fee (2026-12-16 testnet4: every emergency/upgrade grid died unconfirmed while one such miner won the min-difficulty blocks). Each duty
// posting is built here as duty-day.js builds it (buildGrid + the markers it passes as extraOutputs) and must pass that old policy.
// RED until the single-commitment posting is in (design on the card).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGrid } from '../src/grid-build.js';
import { dutyMarkerOutput, backupMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput } from '../../arena-protocol/src/hosting-standing.js';
import { DEPARTURE_ANCHOR_BYTES } from '../../arena-protocol/src/absence.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const OP_RETURN = 0x6a;
const b32 = (n) => new Uint8Array(32).fill(n);
const MAX_SCRIPT = 83;                     // pre-Core-30 -datacarriersize: the whole scriptPubKey
const contract = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x6e), simCoreHash: b32(1),
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [],
  donationSetId: b32(0xd0), censusHeight: 157740, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n, bondMinSats: 50000n, blockTicks: 9000,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  objectionWindowMs: 600000n, nodes: [], protocolVersion: 3,
};

// buildGrid's outs are serialized outputs: value (8 LE) || script length (1) || script
const scriptsOf = (outs) => outs.map((o) => Uint8Array.from(o).subarray(9));
const opReturns = (outs) => scriptsOf(outs).filter((s) => s.length && s[0] === OP_RETURN);
/** Would a pre-Core-30 node relay and mine a transaction with these outputs (its data-carrier rule only)? */
function oldPolicyStandard(outs) {
  const ops = opReturns(outs);
  if (ops.length > 1) return { ok: false, why: `${ops.length} OP_RETURN outputs (${ops.map((s) => s.length).join(', ')} bytes)` };
  if (ops.length === 1 && ops[0].length > MAX_SCRIPT) return { ok: false, why: `an OP_RETURN script of ${ops[0].length} bytes` };
  return { ok: true };
}

const SLOT = 20440, ITEM = 'nextblock-fed-1', ROOT = b32(0x77), HOSTING = b32(0x48);
const grid = (tables, extraOutputs) => buildGrid({ contract, kind: { fields: {} }, slots: 4, tables, windowMs: 900000n, entryAfterStartMs: 60000n,
  committeeTimeMs: 1_800_000_000_000n, firstCloseMs: 1_800_007_260_000n, censusRootFor: () => ROOT, extraOutputs });

// The postings duty-day.js makes (its marker + hosting root as extraOutputs), with one table and with the two of an RPS federation
const POSTINGS = [
  ['day primary, 1 table, with hosting root', 1, () => [dutyMarkerOutput(SLOT, ITEM), hostingMarkerOutput(SLOT, HOSTING)]],
  ['day primary, 1 table, root left out (#4392)', 1, () => [dutyMarkerOutput(SLOT, ITEM)]],
  ['day primary, 2 tables, with hosting root', 2, () => [dutyMarkerOutput(SLOT, ITEM), hostingMarkerOutput(SLOT, HOSTING)]],
  ['backup, 1 table', 1, () => [backupMarkerOutput(SLOT, ITEM)]],
  ['emergency / upgrade, 1 table', 1, () => [dutyMarkerOutput(SLOT, `${ITEM}-emergency`)]],
  ['late day round, 1 table', 1, () => [dutyMarkerOutput(SLOT, `${ITEM}-late`)]],
];

for (const [name, tables, extra] of POSTINGS) {
  test(`#5161 ${name}: one OP_RETURN of at most ${MAX_SCRIPT} bytes, standard before Core 30`, () => {
    const got = grid(tables, extra());
    assert.equal(got.ids.length, tables, 'the grid publishes every table');
    const std = oldPolicyStandard(got.outs);
    assert.ok(std.ok, `not standard before Core 30: ${std.why}`);
  });
}

test('#5161 a departure anchor (one OP_RETURN) fits the 83-byte script limit', () => {
  // "ARN" 'L' || notice || signature, pushed with OP_PUSHDATA1: OP_RETURN, 0x4c, length, payload
  assert.ok(3 + DEPARTURE_ANCHOR_BYTES <= MAX_SCRIPT, `a ${3 + DEPARTURE_ANCHOR_BYTES}-byte OP_RETURN script`);
});
