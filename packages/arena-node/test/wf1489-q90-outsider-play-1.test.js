// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90 outsider-play #1 (gap left by #3956, whose fix only short-circuits a mark the seat ALREADY holds):
// the FIRST POST /first-mark of a fresh entry (a free round, stake 0: any stranger joins one) hands on a first mark
// that endorses a chain of thousands of tickless batches - round.batch takes empty batches until the first ticked one,
// up to 65,535 - all bare, no signatures. batchesEndorsedBy then runs this.batch() once per batch, synchronously,
// and each batch() runs COUNT(*) and SUM(length(bytes)) over every batch already stored for the run: O(n^2) on the
// seat's only thread, in one request. A new free entry per POST repeats it without bound.
// Safe: one POST /first-mark holds the seat's thread no longer than a second.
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

const N = Number(process.env.Q90_BATCHES || 12000);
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

test('q90 #1: the first POST /first-mark of a fresh free entry with a long tickless chain holds the seat under a second', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, ...FUNDED });
  try {
    const key = ed25519.utils.randomSecretKey();
    const rid = (await post(node.port, '/round', encodeRoundContract(contract()))).bytes;
    const e = entryFor(rid, ed25519.getPublicKey(key), 6);
    const eid = (await post(node.port, '/entry', encodeEntryContract(e))).bytes;
    assert.equal(eid.length, 32, 'setup: the attacker\'s own free entry joined');
    assumeStakeSeen(node.round, e);   // a stake of 0: nothing to see (stakeSeen answers FREE)

    // the chain: N tickless batches from genesis, bare (no signatures needed - the mark endorses them)
    const batches = [];
    let prev = GENESIS;
    for (let i = 0; i < N; i++) {
      const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: 0, ticks: [], liquidations: [] };
      batches.push(toHex(encodeInputBatch(b)));
      prev = batchId(b);
    }
    const m = { roundId: rid, entryId: eid, tick: 0, stateHash: b32(3), inputChainHash: prev, previousHash: NO_PREVIOUS };
    const mark = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
    const body = JSON.stringify({ mark: toHex(mark), batches, receipt: null });

    // the seat's thread is this test's thread: the longest gap between 10 ms ticks is how long the seat was held
    let last = performance.now(), held = 0;
    const tick = setInterval(() => { const now = performance.now(); held = Math.max(held, now - last); last = now; }, 10);
    const t0 = performance.now();
    const r = await fetch(`http://127.0.0.1:${node.port}/first-mark`, { method: 'POST', body });
    const answer = await r.text();
    const tookMs = performance.now() - t0;
    await new Promise((res) => setTimeout(res, 30));
    clearInterval(tick);
    const facts = { batches: N, bodyBytes: body.length, status: r.status, tookMs: tookMs.toFixed(0), heldMs: held.toFixed(0),
      stored: node.round.db.prepare('SELECT COUNT(*) n FROM batches WHERE entry_id = ?').get(Buffer.from(eid)).n, answer: answer.slice(0, 120) };
    console.log('  FACTS q90-1:', JSON.stringify(facts));
    assert.ok(body.length < 8 * 1024 * 1024, 'setup: the body is under BODY_MOST');
    assert.ok(held < 1000, `one POST /first-mark (${N} bare tickless batches, ${body.length} bytes, status ${r.status}) held the seat's thread ${held.toFixed(0)} ms in one piece`);
  } finally { await node.close(); }
});
