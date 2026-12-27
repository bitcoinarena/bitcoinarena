// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A shared-world round of version 40 on seven in-memory seats, players that sign batches and marks over the tally core's real states, and the proofs against a
// seat's signed result. Shaped as audit-4611.test.js does it; used by the tests of forfeit-reason.js (kanban #6262).
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { replay } from '../src/replay.js';
import { replayFormOf } from '../src/objection-check.js';
import { coreForRound } from '../src/arbiter.js';
import { resultFrom, signResult, runId } from '../src/verdict.js';
import { decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { joinSignedResult } from '../../arena-protocol/src/result.js';
import { encodeSlashProof, joinSlashEvidence, encodeFraudProof } from '../../arena-protocol/src/slash.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { decodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { TALLY_CORE, TALLY_CORE_HASH, TALLY_CONFIG_HASH } from './plugins/tally/index.js';
import { CORE } from './plugins/tally/core.js';
import { testGame } from './plugins/sign.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { MIN_ENTRY_WINDOW_MS, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { batchId, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { entryId as entryIdOf, runTicksForEntry } from '../../arena-protocol/src/contracts.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

export const b32 = (n) => new Uint8Array(32).fill(n);
export const SEED = 7;
const NOW = 1788700000000;
export const START = BigInt(NOW) + MIN_ENTRY_WINDOW_MS;
const SHARED_CORE = Object.freeze({ ...TALLY_CORE, configs: new Map([[toHex(TALLY_CONFIG_HASH), { worldShared: true }]]) });
const SHARED = testGame({ name: 'tally-shared-6262', cores: new Map([[SHARED_CORE.hash, SHARED_CORE]]), runTicksMax: 600 });
export const HOSTED = [SHARED];
export const msAt = (t) => { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; };

export function world(joins, seatCount = 7) {
  const clock = { now: NOW + 1000 };
  const stores = Array.from({ length: seatCount }, () => openStore(':memory:'));
  const seats = stores.map((db) => new Round(db, () => clock.now, { plugins: HOSTED }));
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: TALLY_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: seatCount, settlementSlots: seatCount, gameId: SHARED.gameId, simCoreHash: TALLY_CORE_HASH,
    committeeTimeMs: BigInt(NOW), randomnessRule: 'bitcoin-block-hash',
    startTimeMs: START, entryCloseMs: START + 200000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 600, startDeadlineTicks: 300,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: seats.map((s) => s.pubkey), protocolVersion: TWO_ZERO_VERSION,
  };
  let rid;
  for (const s of seats) { rid = s.open(contract); s.recordSignerNodes(rid, seats.map((x) => x.pubkey)); }
  const send = (bytes, kind) => {
    const out = seats.map((s) => (kind === 'batch' ? s.signedBatch(bytes) : s.checkpoint(bytes)));
    if (kind === 'mark') for (let i = 0; i < seats.length; i++) for (let j = 0; j < seats.length; j++) if (i !== j) seats[j].takeReceipt(out[i]);
  };
  const players = joins.map((joinTick, n) => {
    const sk = ed25519.utils.randomSecretKey();
    const entry = {
      roundId: rid, playerPubkey: b32(0x40 + n), sessionPubkey: ed25519.getPublicKey(sk), stakeCommitment: b32(0x60 + n),
      stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n, joinTick,
      worldSecret: new Uint8Array(32), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
      copiedRunRule: COPIED_RUN_RULE_HASH_40,
    };
    let eid;
    for (const s of seats) eid = s.enter(entry, { proof: ed25519.sign(entryProofDigest(entryIdOf(entry)), sk) });
    const state = CORE.start(SEED, {}, { runTicks: runTicksForEntry(joinTick, 600, false) });
    const st = { prevBatch: GENESIS, prevMark: NO_PREVIOUS, at: 0, lastMark: null };
    const markOf = (stateHash, previousHash) => ({ roundId: rid, entryId: eid, tick: joinTick + st.at, stateHash, inputChainHash: st.prevBatch, previousHash });
    const signed = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), sk));
    return {
      entry, eid, joinTick, at: () => st.at,
      mark() {
        const m = markOf(fromHex(CORE.stateHash(state)), st.prevMark);
        send(signed(m), 'mark'); st.lastMark = m; st.prevMark = checkpointId(m);
      },
      batch(rows) {
        if (!rows.length) return;
        const b = { roundId: rid, entryId: eid, previousHash: st.prevBatch, firstTick: joinTick + st.at, ticks: rows, liquidations: [] };
        send(signedBatchOf(b, (id) => ed25519.sign(id, sk)), 'batch');
        for (const w of rows) CORE.step(state, w);
        st.prevBatch = batchId(b); st.at += rows.length;
      },
      /** A second mark at the last mark's tick over another state, signed by the session key: the player's own §13B equivocation. */
      forkLastMark() {
        const bytes = signed({ ...st.lastMark, stateHash: b32(0xee) });
        for (const s of seats) { try { s.checkpoint(bytes); } catch { /* refused, and kept as evidence */ } }
      },
      /** Two chains from one later parent: [the last mark, another one of its parent at another tick], both signed by the session key and shown to no seat. */
      laterFork() { return [signed(st.lastMark), signed({ ...st.lastMark, tick: st.lastMark.tick - 7, stateHash: b32(0xee) })]; },
    };
  });
  return { clock, stores, seats, rid, contract, players, at: (tick) => { clock.now = Number(START) + msAt(tick); } };
}

// a run with many input changes: idle, then steering that turns over every four ticks
export const ROWS = Array.from({ length: 420 }, (_, t) => (t < 5 ? [0, 0, 0, 0, 0] : [1, ((t / 4) | 0) % 3 === 0 ? 0 : (((t / 4) | 0) % 2 ? 20000 : -20000), 0, 0, 0]));
export const BOND = { txid: b32(0xb0), vout: 0 };

/** The first player's run, and a second one's that replays it 100 ticks later; every seat has both. `leader` plays the rows. */
export function copiedRound() {
  const w = world([0, 100]), [original, copy] = w.players;
  w.at(1); original.mark();
  for (let end = 60; end <= ROWS.length; end += 60) {
    w.at(end); original.batch(ROWS.slice(end - 60, end)); original.mark();
    if (end === 60) { w.at(100); copy.mark(); }
    w.at(end === 60 ? 101 : end + 45);
    if (end > 60) { copy.batch(ROWS.slice(end - 120, end - 60)); copy.mark(); }
  }
  w.clock.now = Number(START) + 3600000;
  return { ...w, original, copy };
}
/** One player's run; with `forks` it then signs a second mark at its last tick, which every seat refuses and keeps. */
export function playedRound({ forks = false } = {}) {
  const w = world([0]), [player] = w.players;
  w.at(1); player.mark();
  for (let end = 60; end <= 240; end += 60) { w.at(end); player.batch(ROWS.slice(end - 60, end)); player.mark(); }
  if (forks) player.forkLastMark();
  w.clock.now = Number(START) + 3600000;
  return { ...w, player };
}

/** `seat`'s signed result for `player` with `outcome` (its replay's own where none is given), kept in its store; and the complete proof against it on the replay. */
export function accuse(w, seat, player, { outcome = 'FORFEIT', score = 0, honest = false } = {}) {
  const contractBytes = new Uint8Array(seat.get(w.rid).contract), contract = decodeRoundContract(contractBytes), core = coreForRound(contract, w.rid, HOSTED);
  const canonical = seat.canonicalTranscript(w.rid, player.eid);
  const as = (answer, nodePubkey) => { const b = resultFrom({ answer, contract, entry: player.entry, transcript: canonical, entryId: player.eid, nodePubkey, stopped: true }); if (!b.ok) throw new Error(b.why); return b; };
  const run = replay(replayFormOf(decodeTranscript(canonical.bytes)), player.entry, { core, seedWord: SEED });
  const built = as(honest ? run : { ok: true, outcome, score, coreHash: core.hash }, seat.pubkey), signed = signResult(built.result, seat.identity.secret), bytes = joinSignedResult(built.encoded, signed.signature);
  seat.putResult(w.rid, player.eid, seat.pubkey, signed.resultId, bytes);
  const ran = as(run, new Uint8Array(32));
  const sk = b32(0x77), objection = { roundId: w.rid, playerPubkey: player.entry.playerPubkey, transcriptHash: canonical.hash, signedResultId: runId(built.result),
    claimedOutcome: ran.result.outcome, claimedScore: ran.result.score, objectorPubkey: schnorr.getPublicKey(sk), atMs: 5000n };
  const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), sk), transcript: canonical.bytes, receipts: seat.receipts(w.rid, player.eid).bytes });
  const proof = encodeSlashProof({ roundId: w.rid, playerPubkey: player.entry.playerPubkey, nodePubkey: seat.pubkey, transcriptHash: canonical.hash, signedResultId: signed.resultId, bondTxid: BOND.txid, bondVout: BOND.vout });
  return encodeFraudProof({ evidence: joinSlashEvidence(proof, bytes), contract: contractBytes, entry: encodeEntryContract(player.entry), bundle });
}
