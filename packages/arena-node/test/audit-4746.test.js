// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4746 (from the audit's wf20-d1-collusion-settle-1.test.js).
// wf20 d1-collusion-settle-1: A WAY AROUND THE #4170 FIX (audit #4138, test wf1489-q90-seat-settle-1) WITH A COLLUDING PLAYER.
// #4170 made every mark of an objection's transcript carry the entry's session-key signature, so one seat alone can no longer write a run
// for someone else's entry. But the PLAYER holds that session key. A losing player writes a second run of his own entry (other input
// batches, a mark at the same tick as his real last mark over the state those inputs reach - honestly computed under the round's core) and
// signs it; ONE colluding committee seat (1 of 7, far below the threshold) signs a receipt for that mark. checkObjectionBundle on the batch
// path asks only "a receipt by some committee member" per mark and a replay; it never compares the transcript's marks or batches with the
// run the seat itself holds receipted for that entry (storedInputs / ownInputs are read on the live path only; heldThroughTick only checks
// the length). So the honest seat takes the objection: the honestly signed run goes SUSPENDED; a second one against the re-run makes the
// entry VOID (a losing stake back to the colluder, taken from the winners' pool); one after the window files REPLAY_CONTRADICTS slash
// proofs against every honest signer (verify.js fileFirstResultSlashProofs).
//
// The replay here is a small deterministic stand-in core (the same function for the honest run and the fork): the 2.0 tree has no
// nextblock core for the lock-round fixture. It is honest - it reproduces a mark only when the inputs reach that mark's state.
//
// SAFE BEHAVIOUR: an objection whose transcript carries a mark of the entry's session key at a tick where this seat holds ANOTHER
// receipted mark of that key (or whose batches are not the run this seat stored, signed by the session key) is refused - or proves the
// player's equivocation (§13B) - never held against the honestly signed run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { checkObjectionBundle } from '../src/objection-check.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { runId } from '../src/verdict.js';
import { encodeTranscript, transcriptHashFor, GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const TICKS = 40;
const CORE_HASH = b32(0x77);
const contract = { protocolVersion: 40, simCoreHash: CORE_HASH };
const core = { runTicks: 100, ownClock: false };

// THE STAND-IN CORE: state = H(state || words) per tick; a run that ever goes full throttle (word 0 = 65536) DELIVERS, score 9, else FAILED 2
const stateAfter = (ticks, upTo) => { let s = b32(0); for (const x of ticks) { if (x.tick >= upTo) break; s = sha256(Uint8Array.from([...s, ...new Uint8Array(Int32Array.from(x.words).buffer)])); } return s; };
async function replayRun(form, entry, { marks = [] } = {}) {
  for (const m of marks) if (toHex(stateAfter(form.ticks, m.tick)) !== toHex(m.stateHash)) return { ok: true, divergedAt: m.tick, unchecked: 0, outcome: null, score: 0, coreHash: toHex(CORE_HASH) };
  const delivered = form.ticks.some((x) => x.words[0] === 65536);
  return { ok: true, divergedAt: null, unchecked: 0, outcome: delivered ? 'DELIVERED' : 'FAILED', score: delivered ? 9 : 2, coreHash: toHex(CORE_HASH) };
}

test('a losing player and ONE colluding seat: the player\'s self-signed fork of his own run, receipted by the colluder, does not hold an objection against the honestly signed run', async () => {
  const session = ed25519.utils.randomSecretKey();
  const seatKeys = [1, 2, 3, 4, 5, 6, 7].map((i) => { const sk = b32(0x40 + i); return { sk, pk: schnorr.getPublicKey(sk) }; });
  const committee = seatKeys.map((k) => k.pk);
  const colluder = seatKeys[6];
  const rid = b32(0x51);
  const entry = {
    roundId: rid, playerPubkey: b32(0x60), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(0x61), stakeMsat: 100000n, feeMsat: 4000n,
    donationMsat: 0n, joinTick: 0, worldSecret: b32(0x62), vssSharesRef: b32(0x63), stakePoint: secp256k1.Point.BASE.toBytes(true), feePreimage: b32(0x64),
    stakeLockOutpoint: { txid: b32(0x65), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x66), outIdx: 1n }, claimKeyAttestationRef: b32(0x67),
  };
  const eid = entryIdOf(entry);

  const runOf = (wordsAt) => {
    const batch = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: Array.from({ length: TICKS }, (_, t) => wordsAt(t)), liquidations: [], loads: [] };
    const ticks = batch.ticks.map((words, t) => ({ tick: t, words }));
    const mark = { roundId: rid, entryId: eid, tick: TICKS, stateHash: stateAfter(ticks, TICKS), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    const signedMark = joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session));
    const t = { roundId: rid, entryId: eid, batches: [batch], marks: [signedMark] };
    return { batch, mark, signedMark, t, transcript: encodeTranscript(t), hash: transcriptHashFor(t, contract.protocolVersion) };
  };
  const receiptBy = (seat, mark) => { const r = { checkpointId: checkpointId(mark), receivedAtMs: 1000n, nodePubkey: seat.pk }; return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), seat.sk)); };

  // THE HONEST RUN: half throttle, never delivers. Receipted by the honest seats; the committee signs FAILED 2 on it.
  const honest = runOf(() => [32768, 0, 0, 0, 0, 0].slice(0, 5));
  const honestReceipts = new Uint8Array(seatKeys.slice(0, 5).flatMap((s) => [...receiptBy(s, honest.mark)]));
  const signedRun = runId({ roundId: rid, playerPubkey: entry.playerPubkey, outcome: 'FAILED', score: 2, transcriptHash: honest.hash, simCoreHash: CORE_HASH });

  // THE PLAYER'S FORK: full throttle, a mark at the same tick over another state, signed with his own session key; receipted by ONE colluding seat
  const fork = runOf(() => [65536, 0, 0, 0, 0]);
  assert.notEqual(toHex(checkpointId(fork.mark)), toHex(checkpointId(honest.mark)));
  const b = await buildObjectionBundle({ base: 'http://unused', roundId: rid, entryId: eid, signedRunId: signedRun, playerPubkey: entry.playerPubkey,
    claimed: { outcome: 'DELIVERED', score: 9 }, transcript: fork.transcript, receipts: receiptBy(colluder, fork.mark), protocolVersion: 40,
    fetcher: () => { throw new Error('nothing is fetched'); } });

  // THE HONEST SEAT checks it as verify.js does: its own stored run, its receipted marks through tick TICKS
  const stored = { ticks: honest.batch.ticks.map((words, t) => ({ tick: t, words })), liquidations: [], loads: [], samples: [], tapes: [] };
  const control = await checkObjectionBundle({ bundle: (await buildObjectionBundle({ base: 'x', roundId: rid, entryId: eid, signedRunId: signedRun, playerPubkey: entry.playerPubkey,
    claimed: { outcome: 'FAILED', score: 2 }, transcript: honest.transcript, receipts: honestReceipts, protocolVersion: 40, fetcher: () => { throw new Error('no'); } })).bundle,
  roundId: rid, entryId: eid, entry, contract, committee, signedResultId: signedRun, core, roundRandomness: b32(0x9b), verify: (s, m, k) => schnorr.verify(s, m, k),
  replayRun, ownInputs: () => stored, storedInputs: stored, heldThroughTick: TICKS });
  const got = await checkObjectionBundle({ bundle: b.bundle, roundId: rid, entryId: eid, entry, contract, committee, signedResultId: signedRun, core,
    roundRandomness: b32(0x9b), verify: (s, m, k) => schnorr.verify(s, m, k), replayRun, ownInputs: () => stored, storedInputs: stored, heldThroughTick: TICKS,
    knownRun: () => null, referenceRuns: async () => [stored], admitReplay: () => true });
  console.log('  FACTS:', JSON.stringify({ control: { holds: control.holds, why: control.why }, fork: { holds: got.holds, step: got.step, why: got.why },
    honestMark: toHex(checkpointId(honest.mark)).slice(0, 16), forkMark: toHex(checkpointId(fork.mark)).slice(0, 16), sameTick: fork.mark.tick === honest.mark.tick }));
  assert.equal(control.holds, false, 'control: the honest run\'s own bundle must not hold');
  assert.equal(got.holds, false, `the player's own fork, receipted by ONE colluding seat, holds an objection against the honestly signed run: ${got.why}`);

  // THE SAME FORK AS A TAIL (kanban #4746): the honest run whole, then batches no honest seat stored and a later mark the player signed,
  // receipted by the colluder alone - refused too, not a run the committee receipted
  const ext = { roundId: rid, entryId: eid, previousHash: batchId(honest.batch), firstTick: TICKS, ticks: Array.from({ length: 20 }, () => [65536, 0, 0, 0, 0]), liquidations: [], loads: [] };
  const allTicks = [...honest.batch.ticks, ...ext.ticks].map((words, t) => ({ tick: t, words }));
  const tail = { roundId: rid, entryId: eid, tick: TICKS + 20, stateHash: stateAfter(allTicks, TICKS + 20), inputChainHash: batchId(ext), previousHash: checkpointId(honest.mark), sessionPubkey: entry.sessionPubkey };
  const tailSigned = joinSigned(encodeCheckpoint(tail), ed25519.sign(checkpointId(tail), session));
  const tt = { roundId: rid, entryId: eid, batches: [honest.batch, ext], marks: [honest.signedMark, tailSigned] };
  const tb = await buildObjectionBundle({ base: 'x', roundId: rid, entryId: eid, signedRunId: signedRun, playerPubkey: entry.playerPubkey,
    claimed: { outcome: 'DELIVERED', score: 9 }, transcript: encodeTranscript(tt), receipts: new Uint8Array([...honestReceipts, ...receiptBy(colluder, tail)]), protocolVersion: 40,
    fetcher: () => { throw new Error('no'); } });
  const gotTail = await checkObjectionBundle({ bundle: tb.bundle, roundId: rid, entryId: eid, entry, contract, committee, signedResultId: signedRun, core,
    roundRandomness: b32(0x9b), verify: (s, m, k) => schnorr.verify(s, m, k), replayRun, ownInputs: () => stored, storedInputs: stored, heldThroughTick: TICKS });
  console.log('  TAIL:', JSON.stringify({ holds: gotTail.holds, step: gotTail.step, why: gotTail.why }));
  assert.equal(gotTail.holds, false, `the player's tail past the stored run, receipted by ONE colluding seat, holds: ${gotTail.why}`);
  // and the stranger's checker (no stored run handed) still decides on the bundle alone, as before
  const stranger = await checkObjectionBundle({ bundle: b.bundle, roundId: rid, entryId: eid, entry, contract, committee, signedResultId: signedRun, core,
    roundRandomness: b32(0x9b), verify: (s, m, k) => schnorr.verify(s, m, k), replayRun });
  assert.notEqual(stranger.step, 'inputs');
});
