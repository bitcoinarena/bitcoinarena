// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4611 (from wf20 c0-seat-play-1). (angle: ONE malicious seat operator). Bypass of the #4093/#4355 fix (§13D as amended).
//
// §13D as amended decides "who copied whom" by the round-clock tick at which THIS seat receipted the first MARK covering the
// matched span (round.js copiedRun -> receivedTick reads checkpoints.received_ms). But the page sends its inputs as signed
// batches every 6 ticks (BatchEvery, 10 Hz) and marks only once a second (MarkEvery 60): every seat of the committee holds the
// honest player's inputs up to ~54 ticks before the mark that covers them arrives. Committee seats see those batches live (they
// are the player's /play peers, and #4093's read rule lets a committee key read them). ONE malicious seat forwards the honest
// player's batches the moment they arrive to its accomplice copier (an earlier joiner, trailing the round clock inside
// MARK_LAG_TICKS + the start deadline). The copier publishes the same inputs at the same relative ticks 100 ms later, with a mark
// right after each batch. Each honest seat receipts the copier's covering mark BEFORE the victim's own once-a-second mark, so every
// honest seat rules the HONEST player the copy (FORFEIT, score 0, stake lost) and the copier keeps the victim's run.
//
// Safe behaviour: a run whose inputs (signed batches) every seat held first is never ruled the copy of a run whose same inputs
// reached the seats later - the victim is not FORFEIT by §13D; the copier is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { TALLY_CORE, TALLY_CORE_HASH, TALLY_CONFIG_HASH } from './plugins/tally/index.js';
import { testGame } from './plugins/sign.js';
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
// a replay game whose one config plays one shared world (packages/nextblock is not in this tree): tally's core, its config marked worldShared
const SHARED_CORE = Object.freeze({ ...TALLY_CORE, configs: new Map([[toHex(TALLY_CONFIG_HASH), { worldShared: true }]]) });
const SHARED = testGame({ name: 'tally-shared-wf20', cores: new Map([[SHARED_CORE.hash, SHARED_CORE]]), runTicksMax: 600 });
const HOSTED = [SHARED];
const msAt = (t) => { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; };

test('wf20-c0-seat-play-1: a seat-leaked batch stream lets a copier mark first; the honest player whose batches every seat held first is ruled the copy', () => {
  const version = TWO_ZERO_VERSION;
  let now = NOW + 1000;
  const seats = [new Round(openStore(':memory:'), () => now, { plugins: HOSTED }), new Round(openStore(':memory:'), () => now, { plugins: HOSTED })];
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: TALLY_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: 2, settlementSlots: 2, gameId: SHARED.gameId, simCoreHash: TALLY_CORE_HASH,
    committeeTimeMs: BigInt(NOW), randomnessRule: 'bitcoin-block-hash',
    startTimeMs: START, entryCloseMs: START + 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 600, startDeadlineTicks: 300,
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
    copiedRunRule: COPIED_RUN_RULE_HASH_40,
  });
  const C_JOIN = 0, V_JOIN = 100;
  let cid, vid;
  const proofOf = (e, sk) => ({ proof: ed25519.sign(entryProofDigest(entryIdOf(e)), sk) });
  for (const s of seats) {
    const ce = entryOf(1, C_JOIN, keys.copier), ve = entryOf(2, V_JOIN, keys.victim);
    cid = s.enter(ce, proofOf(ce, keys.copier)); vid = s.enter(ve, proofOf(ve, keys.victim));
  }
  // the victim's driving: idle 5 ticks, then steering changing every 4 ticks
  const ROWS = Array.from({ length: 480 }, (_, t) => (t < 5 ? [0, 0, 0, 0, 0] : [65536, ((t / 4) | 0) % 3 === 0 ? 0 : (((t / 4) | 0) % 2 ? 20000 : -20000), 0, 0, 0]));
  // the copier replays the victim's inputs to relative tick 250, then plays its own (so the shared span ends mid-way between two of
  // the victim's once-a-second marks)
  const STOP = 250;
  const COPY = ROWS.map((r, t) => (t < STOP ? r : [65536, 0, 1, 0, 0]));

  const send = (bytes, kind) => {
    const out = [];
    for (const s of seats) out.push(kind === 'batch' ? s.signedBatch(bytes) : s.checkpoint(bytes));
    if (kind === 'mark') for (let i = 0; i < seats.length; i++) for (let j = 0; j < seats.length; j++) if (i !== j) seats[j].takeReceipt(out[i]);
  };
  const player = (eid, sk, joinTick, rows) => {
    const st = { prevBatch: GENESIS, prevMark: NO_PREVIOUS };
    return {
      first() {
        const m = { roundId: rid, entryId: eid, tick: joinTick, stateHash: b32(1), inputChainHash: GENESIS, previousHash: NO_PREVIOUS };
        send(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), sk)), 'mark'); st.prevMark = checkpointId(m);
      },
      batch(fromRel, n) {
        const b = { roundId: rid, entryId: eid, previousHash: st.prevBatch, firstTick: joinTick + fromRel, ticks: rows.slice(fromRel, fromRel + n), liquidations: [] };
        send(signedBatchOf(b, (id) => ed25519.sign(id, sk)), 'batch'); st.prevBatch = batchId(b);
      },
      mark(rel) {
        const m = { roundId: rid, entryId: eid, tick: joinTick + rel, stateHash: b32(2), inputChainHash: st.prevBatch, previousHash: st.prevMark };
        send(joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), sk)), 'mark'); st.prevMark = checkpointId(m);
      },
    };
  };
  const copier = player(cid, keys.copier, C_JOIN, COPY);
  const victim = player(vid, keys.victim, V_JOIN, ROWS);
  now = Number(START) + msAt(10); copier.first();
  now = Number(START) + msAt(V_JOIN); victim.first();
  // the honest page: a batch every 6 ticks, a mark every 60 (BatchEvery / MarkEvery)
  const B = 6, M = 60;
  const victimBatchMs = new Map();
  for (let rel = 0; rel < ROWS.length; rel += B) {
    now = Number(START) + msAt(V_JOIN + rel + B);
    victim.batch(rel, B); victimBatchMs.set(rel, now);
    if ((rel + B) % M === 0) victim.mark(rel + B);
    // the malicious seat forwarded that batch as it arrived; 100 ms later the copier sends the same inputs at its own relative
    // ticks, with a mark right after (a modified client may mark as often as it likes)
    now += 100;
    copier.batch(rel, B); copier.mark(rel + B);
  }
  // every one of the victim's inputs reached the seats before the copier's same inputs
  const bRecv = (eid) => seats[0].db.prepare('SELECT COUNT(*) AS n FROM batches WHERE round_id = ? AND entry_id = ?').get(rid, eid).n;
  assert.ok(bRecv(vid) >= 80 && bRecv(cid) >= 80, 'both runs held at the seat');

  const onVictim = seats[0].copiedRun(rid, vid);
  const onCopier = seats[0].copiedRun(rid, cid);
  console.log(`  copiedRun(victim)=${JSON.stringify(onVictim)} copiedRun(copier)=${JSON.stringify(onCopier)} copier=${toHex(cid).slice(0, 16)} victim=${toHex(vid).slice(0, 16)}`);
  assert.equal(onVictim, null, `the honest player, whose signed batches every seat held 100 ms before the copier's, is ruled the copy (FORFEIT): ${JSON.stringify(onVictim)}`);
  assert.equal(onCopier && onCopier.of, toHex(vid), `the copier is not ruled the copy: ${JSON.stringify(onCopier)}`);
});
