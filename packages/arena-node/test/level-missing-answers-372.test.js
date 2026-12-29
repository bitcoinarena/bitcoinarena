// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5219, #5363: WHAT A MISSING LEVEL MAY NEVER CAUSE. While a seat still derives a day's level a replay answers "not ready"; nobody who asked
// for that replay may read it as a run that does not replay: no objection refused, no accused seat cleared or slashed, nothing kept as the answer.
// The bundle is audit-4676's: here it claims what the replay gives against a signed result that says otherwise, so it holds once the level is there.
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

import { NO_LEVEL_SAID } from '../src/replay.js';
import { withPendingObjection } from '../src/server.js';

const config = { target: 1000, ticks: 120 };
const core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };
const noLevel = { ...core, dayRound: true };
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };

const objected = () => {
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
  const signedRun = runId({ ...built.result, score: built.result.score + 1 });   // the committee signed another score than the run's
  // THE PLAYER'S OBJECTION: the same canonical transcript and its receipts, claiming what the full replay gives
  const fullRun = replay(full, entry, { core, seedWord: 7 });
  const objectorSk = b32(0x77);
  const objection = { roundId, playerPubkey: entry.playerPubkey, transcriptHash: th, signedResultId: signedRun, claimedOutcome: close.outcome === null ? 'FAILED' : close.outcome,
    claimedScore: close.score, objectorPubkey: schnorr.getPublicKey(objectorSk), atMs: 5000n };
  const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), objectorSk), transcript: tBytes, receipts });
  return { bundle, roundId, entryId: eid, entry, contract, committee: [seatPk], signedResultId: signedRun, roundRandomness: b32(1), verify, heldThroughTick: chain.throughTick };
};
const seated = (ready) => async (form, e, options) => (ready() ? replay(form, e, { ...options, core, seedWord: 7 }) : { ok: false, notReady: true, why: NO_LEVEL_SAID });

test('#5219 an objection is not refused by a seat without the level: it says "not ready", and the same objection holds once the level is there', async () => {
  const o = objected(); let ready = false;
  const before = await checkObjectionBundle({ ...o, core: noLevel, replayRun: seated(() => ready) });
  assert.equal(before.holds, false);
  assert.equal(before.notReady, true, `refused: ${before.why}`);
  assert.equal(before.replayedRunId, undefined, 'and no run is named');
  ready = true;
  const after = await checkObjectionBundle({ ...o, core: noLevel, replayRun: seated(() => ready) });
  assert.equal(after.holds, true, after.why);
  assert.equal(after.notReady, undefined);
});

test('#5219 the door asks again while the level is missing, the entry held meanwhile, and takes the objection when it is there', async () => {
  const held = new Map(), pending = new Set(), eid = new Uint8Array(32).fill(9);
  const round = { objectionChecks: held, putPendingObjection: () => pending.add(1), dropPendingObjection: () => pending.delete(1) };
  let asked = 0; const seen = [];
  const got = await withPendingObjection(round, eid, eid, 1, async () => { seen.push([pending.size, held.size]); return ++asked < 3 ? { holds: false, notReady: true, why: NO_LEVEL_SAID } : { holds: true }; }, { everyMs: 1, forMs: 60000 });
  assert.equal(got.holds, true);
  assert.deepEqual(seen, [[1, 0], [1, 1], [1, 1]]);
  assert.deepEqual([pending.size, held.size], [0, 0], 'nothing is left behind');
  const never = await withPendingObjection(round, eid, eid, 1, async () => ({ holds: false, notReady: true, why: NO_LEVEL_SAID }), { everyMs: 1, forMs: 20 });
  assert.equal(never.notReady, true, 'it ends');
  asked = 0;
  await withPendingObjection(round, eid, eid, 1, async () => { asked++; return { holds: false, why: 'no' }; });
  assert.equal(asked, 1, 'a refusal is asked once, as before');
});
