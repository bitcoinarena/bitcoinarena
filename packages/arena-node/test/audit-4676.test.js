// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4676 (audit wf20 c1-game-play-2): THE CLOSE CUTS A RUN AT ITS LAST MARK'S TICK, THE OBJECTION CHECK DOES NOT (gap in #3372 / #3567 on the objection side).
//
// verify.js #atLastMark (kanban #3372, #3567) signs every run at min(last carried mark's tick, end of the inputs it commits to): ticks past the
// last mark decide nothing. round.checkpoint lets a mark at tick T name a batch head whose ticks run past T (it checks only that every tick before T
// is stored), so the canonical transcript of such a run carries batches through tick E > T with its last mark at T. Every honest seat replays
// only the ticks < T at its close and signs that (a run still LIVE there: FAILED). objection-check.js, on the batch path, replays the SAME
// canonical transcript's batches in full (it cuts back to the last mark only when the full replay's outcome is null), gets the run E reached
// (DELIVERED), and an objection claiming it holds against the result every honest seat signed - the evidence judgeProof replays to slash them.
//
// The player chooses this alone (its own last mark), in any game; a game author playing its own game does it with any core.
//
// Safe behaviour: the objection check scores a transcript as the close does - at its last mark (and the inputs it commits to) - so an
// objection to an honest close of the canonical transcript does not hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { replay } from '../src/replay.js';
import { checkObjectionBundle, replayFormOf } from '../src/objection-check.js';
import { resultFrom, runId } from '../src/verdict.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor, checkTranscript, GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { CORE, COUNTER } from './cores/counter.js';

const config = { target: 1000, ticks: 120 };
const core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };

test('kanban #4676 (wf20-c1-2): a canonical transcript whose last mark (tick 100) commits to inputs through tick 119 - the close signs FAILED, an objection claiming DELIVERED does not hold', async () => {
  const b32 = (n) => new Uint8Array(32).fill(n);
  const session = ed25519.utils.randomSecretKey();
  const seatSk = b32(0x41), seatPk = schnorr.getPublicKey(seatSk);
  const roundId = b32(0x0a);
  const entry = { roundId, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7),
    stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const eid = entryIdOf(entry);
  const contract = { simCoreHash: Uint8Array.from(Buffer.from(core.hash, 'hex')), protocolVersion: 40 };
  // THE PLAYER: six batches of 20 ticks (word 10 each: 1200 by tick 120, the target 1000); marks at 20..80 over their own batch, and the LAST
  // mark at tick 100 naming the head of the sixth batch (ticks 100..119) - round.checkpoint takes it: every tick before 100 is stored
  const st = CORE.start(7, config);
  const batches = [];
  let prev = GENESIS;
  for (let k = 0; k < 6; k++) {
    const b = { roundId, entryId: eid, previousHash: prev, firstTick: 20 * k, ticks: Array.from({ length: 20 }, () => [10, 0, 0, 0, 0]), liquidations: [] };
    prev = batchId(b); batches.push(b);
  }
  const marks = [];
  let parent = NO_PREVIOUS, receipts = new Uint8Array(0), stepped = 0;
  for (const [tick, head] of [[20, 0], [40, 1], [60, 2], [80, 3], [100, 5]]) {
    while (stepped < tick) { CORE.step(st, [10, 0, 0, 0, 0]); stepped++; }
    const c = { roundId, entryId: eid, tick, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')), inputChainHash: batchId(batches[head]), previousHash: parent };
    parent = checkpointId(c);
    marks.push(joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), session)));
    const r = { checkpointId: checkpointId(c), nodePubkey: seatPk, receivedAtMs: 1000n + BigInt(tick) };
    const rb = joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), seatSk));
    const all = new Uint8Array(receipts.length + rb.length); all.set(receipts); all.set(rb, receipts.length); receipts = all;
  }
  const tBytes = encodeTranscript({ roundId, entryId: eid, batches, marks });
  const t = decodeTranscript(tBytes);
  const chain = checkTranscript(t);
  assert.equal(chain.ok, true, chain.why);
  const th = transcriptHashFor(t, 40);
  // THE HONEST SEAT'S CLOSE, as verify.js #keep -> #atLastMark runs it on this canonical transcript: throughTick 100, inputsThroughTick 120
  // (round.js canonicalTranscript), last = min(100, 120) = 100; the full replay reaches 120 > 100, so the prefix (ticks < 100) is replayed
  // and signed `stopped` (verify.js #sign)
  const full = replayFormOf(t);
  const last = Math.min(chain.throughTick, 120);
  const prefix = { ticks: full.ticks.filter((x) => x.tick < last), liquidations: [], loads: [], samples: [], tapes: [] };
  const close = replay(prefix, entry, { core, seedWord: 7 });
  const built = resultFrom({ answer: close, contract, entry, transcript: { ...t, hash: th }, entryId: eid, nodePubkey: seatPk, stopped: true });
  assert.equal(built.ok, true, built.why);
  const signedRun = runId(built.result);
  // THE PLAYER'S OBJECTION: the same canonical transcript and its receipts, claiming what the full replay gives
  const fullRun = replay(full, entry, { core, seedWord: 7 });
  const objectorSk = b32(0x77);
  const objection = { roundId, playerPubkey: entry.playerPubkey, transcriptHash: th, signedResultId: signedRun, claimedOutcome: fullRun.outcome,
    claimedScore: fullRun.score, objectorPubkey: schnorr.getPublicKey(objectorSk), atMs: 5000n };
  const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), objectorSk), transcript: tBytes, receipts });
  const checked = await checkObjectionBundle({ bundle, roundId, entryId: eid, entry, contract, committee: [seatPk], signedResultId: signedRun,
    core, roundRandomness: b32(1), verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    replayRun: async (form, e, options) => replay(form, e, { ...options, seedWord: 7 }), heldThroughTick: chain.throughTick });
  console.log(`  FACTS wf20-c1-2: last mark tick ${chain.throughTick}, inputs through 119; close signed ${built.result.outcome} ${built.result.score}; full replay ${fullRun.outcome} ${fullRun.score}; objection holds=${checked.holds} step=${checked.step} - ${String(checked.why).slice(0, 200)}`);
  assert.equal(checked.holds, false, `the objection to the honest close holds: ${checked.why}`);
});
