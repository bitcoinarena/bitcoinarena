// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT play r3 (a9-3-1): POST /first-mark runs round.batchesEndorsedBy over every handed batch on every POST - one
// decode and one ed25519 verify per handed signature (sigOf) and a full round.batch() per batch - before or whatever
// the seat already holds. A player's own first mark may endorse thousands of tickless batches (allowed before the run's
// first tick, up to MAX_TRANSCRIPT_BATCHES), so one 8 MiB body re-sent to the door holds the seat's thread for seconds
// each time, after the chain is already stored (the #3302 "held batch is not checked again" rule does not reach sigOf).
// SAFE: a re-send of a first mark and chain the seat already holds costs about what a refused junk POST of that size costs.
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { assumeStakeSeen } from './assignment.js';
import { HOSTED } from './plugins/hosted.js';

const FUNDED = { funded: () => true };
const b32 = (n) => new Uint8Array(32).fill(n);
const contract = () => ({
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
});
const entryFor = (rid, sessionPubkey, who) => ({
  roundId: rid, playerPubkey: b32(who), sessionPubkey,
  stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});
const post = async (port, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body });
  return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
};

// 2.0 (kanban #4177): at most MAX_LEADING_TICKLESS_BATCHES (64) tickless batches before the run's first tick, and a first mark lies within the
// start deadline (900 ticks here) - so the longest chain a first mark endorses is 64 tickless batches and then one tick a batch: here 64 + 800
// batches of one tick, then one of 60 ticks, the mark at tick 860 (ported by kanban #5109)
const LEAD = 64, N = 800;

test('audit play a9-3-1: a re-sent first mark with its held chain of batches is not re-verified batch by batch', { timeout: 600000 }, async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, ...FUNDED });
  try {
    const key = ed25519.utils.randomSecretKey();
    const rid = (await post(node.port, '/round', encodeRoundContract(contract()))).bytes;
    const e = entryFor(rid, ed25519.getPublicKey(key), 6);
    const eid = (await post(node.port, '/entry', encodeEntryContract(e))).bytes;
    assert.equal(eid.length, 32, 'the attacker joined his own entry');
    assumeStakeSeen(node.round, e);

    // the player's own chain: LEAD tickless batches, N batches of one tick each, then one of 60 ticks; signed by his own session key
    const raws = []; const sigs = [];
    let prev = GENESIS;
    for (let i = 0; i < LEAD; i++) {
      const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: 0, ticks: [], liquidations: [] };
      raws.push(encodeInputBatch(b)); sigs.push(ed25519.sign(batchId(b), key)); prev = batchId(b);
    }
    for (let i = 0; i < N; i++) {
      const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: i, ticks: [[65536, i % 60, 0, 0, 0]], liquidations: [] };
      raws.push(encodeInputBatch(b)); sigs.push(ed25519.sign(batchId(b), key)); prev = batchId(b);
    }
    const last = { roundId: rid, entryId: eid, previousHash: prev, firstTick: N,
      ticks: Array.from({ length: 60 }, (_, i) => [65536, i, 0, 0, 0]), liquidations: [] };
    raws.push(encodeInputBatch(last)); sigs.push(ed25519.sign(batchId(last), key)); prev = batchId(last);
    const m = { roundId: rid, entryId: eid, tick: N + 60, stateHash: b32(3), inputChainHash: prev, previousHash: NO_PREVIOUS };
    const mark = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
    const body = JSON.stringify({ mark: toHex(mark), batches: raws.map(toHex), signatures: sigs.map(toHex), receipt: null });

    const first = await fetch(`http://127.0.0.1:${node.port}/first-mark`, { method: 'POST', body });
    const firstText = await first.text();
    assert.equal(first.status, 200, `the first POST is taken: ${firstText.slice(0, 200)}`);
    const held = node.round.db.prepare('SELECT COUNT(*) n FROM batches WHERE entry_id = ?').get(eid).n;
    assert.equal(held, LEAD + N + 1, 'the whole chain is stored');

    // a junk POST of the same size: the mark's signature zeroed, refused at the mark check
    const junkMark = joinSigned(encodeCheckpoint(m), new Uint8Array(64));
    const junkBody = JSON.stringify({ mark: toHex(junkMark), batches: raws.map(toHex), signatures: sigs.map(toHex), receipt: null });
    const timePost = async (b) => {
      const t0 = performance.now();
      const r = await fetch(`http://127.0.0.1:${node.port}/first-mark`, { method: 'POST', body: b });
      await r.text();
      return { ms: performance.now() - t0, status: r.status };
    };
    const junk = []; const again = [];
    for (let k = 0; k < 3; k++) { junk.push(await timePost(junkBody)); again.push(await timePost(body)); }
    const med = (xs) => xs.map((x) => x.ms).sort((a, b) => a - b)[1];
    const facts = { batches: LEAD + N + 1, bodyBytes: body.length, junkMs: med(junk).toFixed(1), resendMs: med(again).toFixed(1),
      ratio: (med(again) / med(junk)).toFixed(1), resendStatus: again[0].status };
    console.log('FACTS:', JSON.stringify(facts));
    assert.ok(med(again) < 5 * med(junk) + 100,
      `a re-send of the held first mark and chain held the seat ${facts.resendMs} ms, a refused junk POST of the same size ${facts.junkMs} ms`);
  } finally { await node.close(); }
});
