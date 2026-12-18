// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #5197: batchesEndorsedBy carries the chain's head, next tick, sequence and totals along an endorsed chain and stores it in one
// transaction with a savepoint per batch. Pinned here: a chain taken in two steps continues the held one (the carried values start from
// what is stored), and a batch refused mid-chain keeps every batch before it whole and stores nothing of it or after it.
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

// a free entry and a chain of one-tick batches; `skipAt`: that batch names the tick after the one due (refused by batch())
async function setup(node, n, skipAt = -1) {
  const key = ed25519.utils.randomSecretKey();
  const rid = (await post(node.port, '/round', encodeRoundContract(contract()))).bytes;
  const e = entryFor(rid, ed25519.getPublicKey(key), 6);
  const eid = (await post(node.port, '/entry', encodeEntryContract(e))).bytes;
  assert.equal(eid.length, 32, 'setup: the free entry joined');
  assumeStakeSeen(node.round, e);
  const raws = [], ids = [];
  let prev = GENESIS;
  for (let i = 0; i < n; i++) {
    const b = { roundId: rid, entryId: eid, previousHash: prev, firstTick: i >= skipAt && skipAt >= 0 ? i + 1 : i, ticks: [[i, 0, 0, 0, 0]], liquidations: [] };
    raws.push(encodeInputBatch(b));
    prev = batchId(b);
    ids.push(prev);
  }
  const markThrough = (k) => {
    const m = { roundId: rid, entryId: eid, tick: 0, stateHash: b32(3), inputChainHash: k < 0 ? GENESIS : ids[k], previousHash: NO_PREVIOUS };
    return joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
  };
  return { rid, eid, raws, ids, markThrough };
}
const rowsOf = (round, eid) => ({
  batches: round.db.prepare('SELECT seq, batch_id FROM batches WHERE entry_id = ? ORDER BY seq').all(Buffer.from(eid)).map((r) => [r.seq, toHex(new Uint8Array(r.batch_id))]),
  ticks: round.db.prepare('SELECT tick FROM ticks WHERE entry_id = ? ORDER BY tick').all(Buffer.from(eid)).map((r) => r.tick),
});

test('#5197: an endorsed chain taken in two steps continues the held one - sequence, head and next tick carried from what is stored', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, ...FUNDED });
  try {
    const { eid, raws, ids, markThrough } = await setup(node, 10);
    const first = node.round.batchesEndorsedBy(markThrough(4), raws.slice(0, 5));
    assert.deepEqual(first, { ok: true, taken: 5 });
    const second = node.round.batchesEndorsedBy(markThrough(9), raws);
    assert.deepEqual(second, { ok: true, taken: 10 }, 'the five held are repeats (taken, nothing written), the five new continue the chain');
    const rows = rowsOf(node.round, eid);
    assert.deepEqual(rows.batches, ids.map((id, i) => [i, toHex(id)]), 'seq 0..9 in chain order, no gap, no repeat');
    assert.deepEqual(rows.ticks, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(toHex(node.round.head(node.round.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(Buffer.from(eid)).round_id, eid)), toHex(ids[9]));
    assert.equal(node.round.nextTick(node.round.db.prepare('SELECT round_id FROM entries WHERE entry_id = ?').get(Buffer.from(eid)).round_id, eid), 10);
  } finally { await node.close(); }
});

test('#5197: a batch refused mid-chain keeps every batch before it whole and stores nothing of it or after it', async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, ...FUNDED });
  try {
    const { eid, raws, ids, markThrough } = await setup(node, 10, 6);
    const r = node.round.batchesEndorsedBy(markThrough(9), raws);
    assert.deepEqual(r, { ok: true, taken: 6 }, 'batch 6 names tick 7 where 6 is due: refused, and every later one no longer follows the head');
    const rows = rowsOf(node.round, eid);
    assert.deepEqual(rows.batches, ids.slice(0, 6).map((id, i) => [i, toHex(id)]));
    assert.deepEqual(rows.ticks, [0, 1, 2, 3, 4, 5]);
    assert.equal(node.round.db.isTransaction, false, 'no transaction left open');
  } finally { await node.close(); }
});
