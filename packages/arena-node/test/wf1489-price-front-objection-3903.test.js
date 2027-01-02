// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3903 (found by #3901 on the 2.0 devnet, price feed on as on the live seats): a price round's signed result carries the front its run ended
// on (§13 front_*). The objection check built the replayed and the claimed run without it, so they never equalled the signed run: an honest bundle,
// claiming exactly the signed outcome and score, HELD against an honest committee, and every auditor (which replays through the same check) objected
// instead of AUDITing. The honest bundle must be refused "the replay agrees with the signed result", and the replay must name the signed run.
// Here the check itself, for a round of protocol 40 and up (a sample one seat attested is played up to 41): the front is read off the run's samples. Seats that sign the constant front of
// an older round, asked at POST /objection and by a stranger: wf1489-price-front-cutover-3903.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { b32 } from './window-fixture.js';
import { CORE, COUNTER } from './cores/counter.js';
import { replay } from '../src/replay.js';
import { checkObjectionBundle, replayFormOf } from '../src/objection-check.js';
import { resultFrom, runId } from '../src/verdict.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor, GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { FRONT, frontOfRun } from '../../arena-protocol/src/round-result.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const config = { target: 1000, ticks: 120 }, WORDS = [10, 0, 0, 0, 0];
const core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };
const session = b32(0x31), seat = b32(0x41), objector = b32(0x77), roundId = b32(0x0a);
const seatKey = schnorr.getPublicKey(seat);
const entry = { roundId, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
  feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
const entryId = entryIdOf(entry);

/** The run its committee signed with `front`, objected to with that same outcome and score: what the check says. */
async function objected(protocolVersion, { front, attests }) {
  const contract = { simCoreHash: Uint8Array.from(Buffer.from(core.hash, 'hex')), protocolVersion };
  const batch = { roundId, entryId, previousHash: GENESIS, firstTick: 0, ticks: Array.from({ length: 120 }, () => WORDS), liquidations: [], attests };
  const st = CORE.start(7, config);
  for (let t = 0; t < 120; t++) CORE.step(st, WORDS);
  const mark = { roundId, entryId, tick: 120, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  const receipt = { checkpointId: checkpointId(mark), nodePubkey: seatKey, receivedAtMs: 1000n };
  const receipts = joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), seat));
  const transcript = encodeTranscript({ roundId, entryId, batches: [batch], marks: [joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session))] });
  const t = decodeTranscript(transcript), transcriptHash = transcriptHashFor(t, protocolVersion);
  const replayRun = async (form, e, options) => replay(form, e, { ...options, seedWord: 7 });
  const built = resultFrom({ answer: await replayRun(replayFormOf(t), entry, { core }), contract, entry, transcript: { ...t, hash: transcriptHash }, entryId, nodePubkey: seatKey, stopped: true });
  assert.equal(built.ok, true, built.why);
  const signedResultId = runId({ ...built.result, ...(front || frontOfRun(t.batches)) });
  const objection = { roundId, playerPubkey: entry.playerPubkey, transcriptHash, signedResultId, claimedOutcome: built.result.outcome, claimedScore: built.result.score,
    objectorPubkey: schnorr.getPublicKey(objector), atMs: 5000n };
  const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), objector), transcript, receipts });
  const said = await checkObjectionBundle({ bundle, roundId, entryId, entry, contract, committee: [seatKey], signedResultId, core, roundRandomness: b32(1),
    verify: (sig, msg, key) => schnorr.verify(sig, msg, key), replayRun });
  return { said, signed: toHex(signedResultId), plain: toHex(runId(built.result)) };
}
const SAMPLES = [[10, 0, 8_300_000, []], [90, 0, 8_300_500, []]];

for (const version of [40, 41]) test(`#3903 protocol ${version}: the honest objection to a run signed with the front of its attested samples is refused, and the replay names the signed run`, async () => {
  const { said, signed, plain } = await objected(version, { attests: SAMPLES });
  assert.notEqual(signed, plain, 'setup: the front makes it another run id');
  assert.deepEqual([said.holds, said.why, said.replayedRunId], [false, 'the replay agrees with the signed result', signed]);
});

test('#3903 a front the run\'s samples do not show is still contradicted', async () => {
  const { said } = await objected(41, { attests: SAMPLES, front: { front: FRONT.BEARS, frontOpenCents: 8_300_500, frontCloseCents: 8_300_000, frontMode: 1 } });   // the samples rise; SIM / FLAT / 0 / 0 is a form the seats sign (kanban #8447, objection-front-8447.test.js)
  assert.equal(said.holds, true, said.why);
});
