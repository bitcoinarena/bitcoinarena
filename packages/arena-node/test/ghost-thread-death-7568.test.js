// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7568: the warm ghosts of one core share one kept thread, and core-sandbox.js ends it when an ask misses its deadline.
// Every run in it is gone then; ghosts.js kept them, so the OTHER trucks of that game were pictured no more until their round
// closed. A run that only lost the thread is opened again; the run whose own step ended it is not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Ghosts, STEP_BUDGET } from '../src/ghosts.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const BEACON = { hash: b32(0x9b), height: 900001, timeMs: 900n };
const CONTRACT = {
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7,
  settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 140500n, entryCloseMs: 2000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3,
  rankDenominator: 4, nodes: [b32(4)],
};
const entryFor = (rid, i) => ({
  roundId: rid, playerPubkey: b32(0x50 + i), sessionPubkey: b32(0x60 + i), stakeCommitment: b32(7),
  stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e + i),
  vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
  stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
  claimKeyAttestationRef: new Uint8Array(32),
});
const wordsAt = (t) => [45875, ((t * 977) % 30000) - 15000, (t % 700) < 40 ? 65536 : 0, 0, 0];

test('a missed deadline: the other truck moves again, also when opening it again is first refused; the truck that missed is not reopened', { timeout: 120000 }, (t) => {
  // the sandbox charges a slow ask by performance.now(): `jump` makes each ask look that long, `skew` lets the window pass
  const real = performance.now.bind(performance);
  let skew = 0, jump = 0;
  t.mock.method(performance, 'now', () => { skew += jump; return real() + skew; });

  const round = new Round(openStore(':memory:'), undefined, { plugins: HOSTED });
  const seat = () => new Ghosts(round, { plugins: HOSTED, randomnessFor: () => BEACON });
  const ghosts = seat();
  const rid = round.open(CONTRACT);
  const trucks = [0, 1].map((i) => ({ eid: round.enter(entryFor(rid, i)), head: GENESIS, next: 0 }));
  const publish = (truck, n) => {
    const ticks = Array.from({ length: n }, (_, j) => wordsAt(truck.next + j));
    const batch = { roundId: rid, entryId: truck.eid, previousHash: truck.head, firstTick: truck.next, ticks, liquidations: [], loads: [] };
    round.batch(encodeInputBatch(batch));
    truck.head = batchId(batch);
    truck.next += n;
  };
  const [a, b] = trucks;
  const runOf = (truck) => ghosts.runs.get(`${toHex(rid)}:${toHex(truck.eid)}`);
  const pictured = (truck) => ghosts.latest(rid, truck.eid);
  for (const truck of trucks) { publish(truck, 50); const m = pictured(truck); assert.equal(m.ghost?.tick, 49, m.why); }
  for (const truck of trucks) { publish(truck, 50); publish(truck, 50); publish(truck, 50); }

  // A's OWN STEP MISSES ITS DEADLINE: 150 ticks asked with 1 ms
  const aRun = runOf(a);
  const box = aRun.s;
  aRun.s = { ...box, call: (op, input, within) => box.call(op, input, op === 'stepTo' ? 1 : within) };
  assert.match(String(pictured(a).why), /did not stop within 1 ms \(stepTo\)/);

  // B was in the same thread
  assert.match(String(pictured(b).why), /went with its thread/);

  // ITS FIRST TRY TO OPEN AGAIN MEETS A SPENT TIME BUDGET
  jump = 1500;
  for (let i = 0; i < 2; i++) assert.throws(() => box.call('pose', { id: aRun.id }));
  jump = 0;
  assert.match(String(pictured(b).why), /not asked again here for now/);

  // the budget's window passes: B is opened again and catches up, STEP_BUDGET ticks a picture, to the truck a cold replay shows
  skew += 61000;
  const first = pictured(b);
  assert.equal(first.ghost?.tick, STEP_BUDGET - 1, first.why);
  const caughtUp = pictured(b);
  assert.equal(caughtUp.ghost?.tick, b.next - 1, caughtUp.why);
  const cold = seat().frameFor(rid, b.eid, b.next - 1);
  assert.equal(cold.ok, true, cold.why);
  assert.deepEqual([caughtUp.ghost.x, caughtUp.ghost.z, caughtUp.ghost.heading], [cold.ghost.x, cold.ghost.z, cold.ghost.heading]);

  // AND A STAYS AS IT IS: its run is neither let go nor opened again
  assert.equal(pictured(a).ok, false);
  assert.equal(pictured(a).ok, false);
  assert.equal(runOf(a), aRun);
});
