// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Audit #1489 r50 play-1: §13D (copied run, protocol 39) decides WHO copied WHOM by join_tick alone, while the round clock
// (#3680, also 39) receipts a run up to MARK_LAG_TICKS + the start deadline behind the round. An entrant with the EARLIER join
// tick (by less than that lag) trails a later joiner: it reads the victim's live inputs (GET /replay/transcript answers while
// the round runs), plays them at the same ticks relative to its own join tick, 300-400 ticks behind the round - every batch and
// mark taken and receipted by the committee. At the close the HONEST later joiner, whose inputs every seat held first, is the
// one §13D signs FORFEIT (copiedRun names the copier as the original); the copier keeps the victim's score.
//
// Safe behaviour: a run whose inputs this seat held FIRST (by the seat's own receipt times) is not ruled the copy of a run
// that was published after it - the honest victim is not FORFEIT by §13D.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';
import { TRUCK_CORE_HASH, TRUCK_SHARED_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { MIN_ENTRY_WINDOW_MS, COPIED_RUN_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeInputBatch, batchId, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { COPIED_RUN_RULE_HASH, COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { usePriceFrontTableForTest } from '../../arena-protocol/src/price-front-cutover.js';
import { MARK_LAG_TICKS } from '../src/round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1788700000000;
const START = BigInt(NOW) + MIN_ENTRY_WINDOW_MS;
// the first whole ms at which the round clock reads tick t
const msAt = (t) => { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; };

// kanban #4093 (ruling #4355): the scenario is a function so its variants run beside it - `delayMs` is how long after the victim's chunk the
// copier publishes the same inputs (0: the same moment, the same receipt tick)
function scenario({ delayMs = 1000, version = COPIED_RUN_VERSION } = {}) {
  let now = NOW + 1000;
  const seats = [new Round(openStore(':memory:'), () => now, { plugins: HOSTED }), new Round(openStore(':memory:'), () => now, { plugins: HOSTED })];
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_SHARED_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
    committeeTimeMs: BigInt(NOW), randomnessRule: 'bitcoin-block-hash',
    startTimeMs: START, entryCloseMs: START + 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: seats.map((s) => s.pubkey), protocolVersion: version,
  };
  let rid;
  for (const s of seats) { rid = s.open(contract); s.recordSignerNodes(rid, seats.map((x) => x.pubkey)); }

  const keys = { victim: ed25519.utils.randomSecretKey(), copier: ed25519.utils.randomSecretKey() };
  const entryOf = (n, joinTick, sk) => ({
    roundId: rid, playerPubkey: b32(0x40 + n), sessionPubkey: ed25519.getPublicKey(sk), stakeCommitment: b32(0x60 + n),
    stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n, joinTick,
    worldSecret: new Uint8Array(32), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
    copiedRunRule: version >= TWO_ZERO_VERSION ? COPIED_RUN_RULE_HASH_40 : COPIED_RUN_RULE_HASH,
  });
  // the copier entered first, at join tick 0; the honest victim joins at tick 300 (5 s into the round)
  const C_JOIN = 0, V_JOIN = 300;
  let cid, vid;
  // a round of 40 takes an entry only with its entry proof (kanban #3824): the session key's signature over the entry id
  const proofOf = (e, sk) => (version >= TWO_ZERO_VERSION ? { proof: ed25519.sign(entryProofDigest(entryIdOf(e)), sk) } : undefined);
  for (const s of seats) {
    const ce = entryOf(1, C_JOIN, keys.copier), ve = entryOf(2, V_JOIN, keys.victim);
    cid = s.enter(ce, proofOf(ce, keys.copier)); vid = s.enter(ve, proofOf(ve, keys.victim));
  }

  // the victim's own driving: 5 idle ticks, then steering that changes every few ticks (far more than 32 changes)
  const ROWS = Array.from({ length: 600 }, (_, t) => (t < 5 ? [0, 0, 0, 0, 0] : [65536, ((t / 4) | 0) % 3 === 0 ? 0 : (((t / 4) | 0) % 2 ? 20000 : -20000), 0, 0, 0]));

  // one run's publishing, chunk by chunk: a signed batch and its signed mark to both seats, every receipt carried to the other
  const run = (eid, sk, joinTick) => {
    const st = { prevBatch: GENESIS, prevMark: NO_PREVIOUS, firstSent: false };
    const send = (bytes, kind) => {
      const out = [];
      for (const s of seats) out.push(kind === 'batch' ? s.signedBatch(bytes) : s.checkpoint(bytes));
      if (kind === 'mark') for (let i = 0; i < seats.length; i++) for (let j = 0; j < seats.length; j++) if (i !== j) seats[j].takeReceipt(out[i]);
      return out;
    };
    return {
      first() {
        const m = { roundId: rid, entryId: eid, tick: joinTick, stateHash: b32(1), inputChainHash: GENESIS, previousHash: NO_PREVIOUS };
        const bytes = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), sk));
        send(bytes, 'mark'); st.prevMark = checkpointId(m);
      },
      chunk(fromRel, n) {
        const b = { roundId: rid, entryId: eid, previousHash: st.prevBatch, firstTick: joinTick + fromRel, ticks: ROWS.slice(fromRel, fromRel + n), liquidations: [] };
        send(signedBatchOf(b, (id) => ed25519.sign(id, sk)), 'batch');
        st.prevBatch = batchId(b);
        const m = { roundId: rid, entryId: eid, tick: joinTick + fromRel + n, stateHash: b32(2), inputChainHash: st.prevBatch, previousHash: st.prevMark };
        send(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), sk)), 'mark');
        st.prevMark = checkpointId(m);
      },
    };
  };
  const copier = run(cid, keys.copier, C_JOIN);
  const victim = run(vid, keys.victim, V_JOIN);

  // the copier's first mark in its start window (idle: no change yet), well before the victim even joins
  now = Number(START) + msAt(10); copier.first();
  // the victim plays live; each 60-tick chunk is published as the round clock reaches its end
  now = Number(START) + msAt(V_JOIN); victim.first();
  const CHUNK = 60;
  let maxBehind = 0;
  for (let rel = 0; rel < ROWS.length; rel += CHUNK) {
    now = Number(START) + msAt(V_JOIN + rel + CHUNK); victim.chunk(rel, CHUNK);
    // ...and 1 s later the copier, having read those ticks (GET /replay/transcript), publishes the same inputs at the same ticks
    // relative to ITS join tick - 300 ticks earlier on the round clock: ~360 ticks behind it, inside MARK_LAG_TICKS + the deadline
    now += delayMs;
    const behind = Number(ticksForMs(BigInt(now) - START).ticks) - (C_JOIN + rel + CHUNK);
    maxBehind = Math.max(maxBehind, behind);
    copier.chunk(rel, CHUNK);
  }
  return { seats, rid, cid, vid, maxBehind, contract, C_JOIN, V_JOIN };
}

test('r50-play-1: an earlier joiner trailing a later joiner (inside the round-clock lag) gets the honest later joiner FORFEIT by §13D', () => {
  const { seats, rid, cid, vid, maxBehind, contract, C_JOIN, V_JOIN } = scenario();
  assert.ok(maxBehind <= MARK_LAG_TICKS + startDeadlineOf(contract), 'the trailing stays inside the round-clock lag');

  // every input of the victim reached the seat before the copier's same input did - the seat's own receipts say so
  const firstReceived = (eid) => seats[0].db.prepare('SELECT MIN(received_ms) AS m FROM checkpoints WHERE round_id = ? AND entry_id = ? AND tick > ?').get(rid, eid, eid === cid ? C_JOIN : V_JOIN).m;
  assert.ok(Number(firstReceived(vid)) < Number(firstReceived(cid)), 'the victim published first');

  const onVictim = seats[0].copiedRun(rid, vid);
  const onCopier = seats[0].copiedRun(rid, cid);
  console.log(`  maxBehind=${maxBehind} bound=${MARK_LAG_TICKS + startDeadlineOf(contract)} copiedRun(victim)=${JSON.stringify(onVictim)} copiedRun(copier)=${JSON.stringify(onCopier)} copier=${toHex(cid).slice(0, 16)}`);
  assert.equal(onVictim, null, `the honest victim, whose inputs every seat held first, is ruled a copy of the trailing copier and signed FORFEIT: ${JSON.stringify(onVictim)}`);
  // ruling #4355 2: the trailing earlier joiner is the copy
  assert.equal(onCopier && onCopier.of, toHex(vid), `the copier whose matched span was receipted after the victim's is not ruled the copy: ${JSON.stringify(onCopier)}`);
});

test('r50-play-1 (#4355): below the 1.9.31 cut-over height a round is judged as before - join order alone', () => {
  usePriceFrontTableForTest({ regtest: 10_000_000, testnet4: null, mainnet: null });
  try {
    const { seats, rid, cid, vid } = scenario();
    assert.equal(seats[0].copiedRun(rid, cid), null);
    assert.equal((seats[0].copiedRun(rid, vid) || {}).of, toHex(cid), 'below the height the later joiner is the copy, as on 1.9.30');
  } finally { usePriceFrontTableForTest(null); }
});

test('r50-play-1 (#4355): matched spans receipted at the same round-clock tick - neither forfeits', () => {
  const { seats, rid, cid, vid } = scenario({ delayMs: 0 });
  assert.equal(seats[0].copiedRun(rid, cid), null);
  assert.equal(seats[0].copiedRun(rid, vid), null);
});

test('r50-play-1 (#4355): a later joiner whose matched span was receipted after the earlier joiner\'s still forfeits', () => {
  // the earlier joiner's same inputs reach the seats 500 ms BEFORE the later joiner's: the later joiner replayed it
  const { seats, rid, cid, vid } = scenario({ delayMs: -500 });
  assert.equal(seats[0].copiedRun(rid, cid), null);
  assert.equal((seats[0].copiedRun(rid, vid) || {}).of, toHex(cid), 'the later joiner that carried the matched span later is the copy');
});

test('r50-play-1 (#4355, 2.0): a round of version 40 binds the amended rule\'s hash and is judged by it whatever the cut-over height', () => {
  usePriceFrontTableForTest({ regtest: 10_000_000, testnet4: null, mainnet: null });
  try {
    const { seats, rid, cid, vid } = scenario({ version: TWO_ZERO_VERSION });
    assert.equal(seats[0].copiedRun(rid, vid), null, 'the honest later joiner is ruled the copy in a 40 round');
    assert.equal((seats[0].copiedRun(rid, cid) || {}).of, toHex(vid));
  } finally { usePriceFrontTableForTest(null); }
});
