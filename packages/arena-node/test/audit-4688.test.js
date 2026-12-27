// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4688: the regression test of that card (from the audit worktree wt-c0-outsider-play).
// wf20 c0-outsider-play #1 (gap in #4177, whose fix caps only the TICKLESS batches before a run's first tick): the first POST
// /first-mark of a fresh entry (a free round, stake 0: any stranger joins one) hands on a first mark at tick 0 that endorses a
// chain of one-tick batches reaching the run's end - batchesEndorsedBy decodes them all and runs this.batch() once per batch,
// synchronously, and each batch() runs COUNT(*) and SUM(length(bytes)) over every batch already stored for the run: O(n^2) on the
// seat's only thread, in one request. Every batch is one a run may carry (one tick, in order, inside the run); none is signed.
// Safe: one POST /first-mark holds the seat's thread for a moment, not for seconds: under 2 s of the thread's own processor time,
// which other work on the machine does not add to (kanban #7738; about 1.1 s on a slow laptop, 12 s with the recount above), and
// under 5 s on the clock, for a seat that stands still without using the processor.
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { createHash } from 'node:crypto';
import { COUNTER, COUNTER_HASH } from './cores/counter.js';
import { testGame } from './plugins/sign.js';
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
// packages/nextblock is not in this tree: a replayed game of its own whose run is 10,800 ticks - Orange Pill Run's runTicksMax
// (manifest-info.js), and "an honest 10,800-tick run" (transcript.js RUN_MAX_BATCH_BYTES). The counter core, one config of that length.
const BLOCK_TICKS = 10800;
const LONG_CONFIG = { target: 1000, ticks: BLOCK_TICKS };
const LONG_CONFIG_HASH = createHash('sha256').update(`counter-config:${LONG_CONFIG.target}:${LONG_CONFIG.ticks}`).digest();
const LONG_CORE = Object.freeze({ ...COUNTER, configs: new Map([[LONG_CONFIG_HASH.toString('hex'), LONG_CONFIG]]) });
const LONG_GAME = testGame({ name: 'long-counter', cores: new Map([[COUNTER_HASH, LONG_CORE]]), runTicksMax: BLOCK_TICKS });
const HOSTED = [LONG_GAME];
const TRUCK_V3_CONFIG_HASH = new Uint8Array(LONG_CONFIG_HASH), NEXTBLOCK_GAME_ID = LONG_GAME.gameId, TRUCK_CORE_HASH = Buffer.from(COUNTER_HASH, 'hex');

const N = Number(process.env.C0_BATCHES || BLOCK_TICKS);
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

test('audit #4688 (gap in #4177): the first POST /first-mark of a fresh free entry endorsing one ONE-TICK batch per tick of the run holds the seat for under two processor seconds', async () => {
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
      const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: i, ticks: [[0, 0, 0, 0, 0]], liquidations: [] };
      batches.push(toHex(encodeInputBatch(b)));
      prev = batchId(b);
    }
    const m = { roundId: rid, entryId: eid, tick: 0, stateHash: b32(3), inputChainHash: prev, previousHash: NO_PREVIOUS };
    const mark = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
    const body = JSON.stringify({ mark: toHex(mark), batches, receipt: null });

    // the seat's thread is this test's thread. Between two 10 ms ticks: its processor time, and the time on the clock
    const usedMs = () => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };
    let lastUsed = usedMs(), last = performance.now(), heldCpu = 0, held = 0;
    const tick = setInterval(() => {
      const used = usedMs(), now = performance.now();
      heldCpu = Math.max(heldCpu, used - lastUsed); held = Math.max(held, now - last);
      lastUsed = used; last = now;
    }, 10);
    const t0 = performance.now();
    const r = await fetch(`http://127.0.0.1:${node.port}/first-mark`, { method: 'POST', body });
    const answer = await r.text();
    const tookMs = performance.now() - t0;
    await new Promise((res) => setTimeout(res, 30));
    clearInterval(tick);
    const facts = { batches: N, bodyBytes: body.length, status: r.status, tookMs: tookMs.toFixed(0), heldCpuMs: heldCpu.toFixed(0), heldMs: held.toFixed(0),
      stored: node.round.db.prepare('SELECT COUNT(*) n FROM batches WHERE entry_id = ?').get(Buffer.from(eid)).n, answer: answer.slice(0, 120) };
    console.log('  FACTS 4688:', JSON.stringify(facts));
    assert.ok(body.length < 8 * 1024 * 1024, 'setup: the body is under BODY_MOST');
    const what = `one POST /first-mark (${N} bare one-tick batches, ${body.length} bytes, status ${r.status}) held the seat's thread`;
    assert.ok(heldCpu < 2000, `${what} for ${heldCpu.toFixed(0)} ms of processor time in one piece`);
    assert.ok(held < 5000, `${what} for ${held.toFixed(0)} ms on the clock in one piece`);
  } finally { await node.close(); }
});
