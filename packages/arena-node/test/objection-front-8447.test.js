// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The honest close signs from Round.canonicalTranscript; an honest bundle of that very transcript must not hold.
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
import { batchId, encodeInputBatch } from '../../arena-protocol/src/batch.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { CONSTANT_FRONT } from '../../arena-protocol/src/price-front-cutover.js';
import { Round } from '../src/round.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { priceReadingId, certifiedPriceSampleId, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';

const config = { target: 1000, ticks: 120 }, WORDS = [10, 0, 0, 0, 0];
const core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };
const session = b32(0x31), seat = b32(0x41), stranger = b32(0x77), roundId = b32(0x0a);
const seatKey = schnorr.getPublicKey(seat);
const entry = { roundId, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
  feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
const entryId = entryIdOf(entry);

// An honest price run: its batch plays one attested committee sample, and the close signs it (verify.js #sign: resultFrom over
// the canonical transcript, priceRound). `objectTo(signed)`: a stranger disputes the signed result `signed` with the true run.
async function priceRun() {
  const version = 41;
  const base = decodeRoundContract(Uint8Array.from(Buffer.from(readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1], 'hex')));
  const contractBytes = encodeRoundContract({ ...base, protocolVersion: version, simCoreHash: Uint8Array.from(Buffer.from(core.hash, 'hex')) });
  const contract = decodeRoundContract(contractBytes);
  const batch = { roundId, entryId, previousHash: GENESIS, firstTick: 0, ticks: Array.from({ length: 60 }, () => WORDS), liquidations: [],
    samples: [[10, centsToTapeUnits(8_300_000)]], attests: [[10, 0, 8_300_000, []]] };
  const st = CORE.start(7, config);
  for (let t = 0; t < 60; t++) CORE.step(st, WORDS);
  const mark = { roundId, entryId, tick: 60, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  const receipt = { checkpointId: checkpointId(mark), nodePubkey: seatKey, receivedAtMs: 1000n };
  const receipts = joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), seat));
  const markBytes = joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session));
  // THE CLOSE'S OWN TRANSCRIPT: Round.canonicalTranscript over the seat's rows
  const rows = (sql) => (/FROM checkpoints/.test(sql) ? [{ checkpoint_id: checkpointId(mark), tick: 60, bytes: markBytes }] : [{ bytes: encodeInputBatch(batch) }]);
  const seatStore = { db: { prepare: (sql) => ({ all: () => rows(sql), get: () => ({ contract: contractBytes }) }) }, receiptCount: () => 99, get: () => ({ contract: contractBytes }) };
  const canonical = Round.prototype.canonicalTranscript.call(seatStore, roundId, entryId);
  const replayRun = async (form, e, options) => replay(form, e, { ...options, seedWord: 7 });
  const t = decodeTranscript(canonical.bytes);
  const built = resultFrom({ answer: await replayRun(replayFormOf(t), entry, { core }), contract, entry, transcript: canonical, entryId, nodePubkey: seatKey, stopped: true, priceRound: true });
  assert.equal(built.ok, true, built.why);
  const objectTo = (signed) => {
    const signedResultId = runId(signed);
    const objection = { roundId, playerPubkey: entry.playerPubkey, transcriptHash: canonical.hash, signedResultId,
      claimedOutcome: built.result.outcome, claimedScore: built.result.score, objectorPubkey: schnorr.getPublicKey(stranger), atMs: 5000n };
    const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), stranger), transcript: canonical.bytes, receipts });
    return checkObjectionBundle({ bundle, roundId, entryId, entry, contract, committee: [seatKey], signedResultId, core, roundRandomness: b32(1),
      verify: (s, m, k) => schnorr.verify(s, m, k), replayRun, storedInputs: replayFormOf(t), heldThroughTick: 60 });
  };
  return { built, t, objectTo };
}

test('au1-filep2-u113- the honest bundle of a price run signed from canonicalTranscript is refused', async () => {
  const { built, t, objectTo } = await priceRun();
  const got = await objectTo(built.result);
  console.log('# GOT', got.holds, got.step, got.why, 'signed frontMode', built.result.frontMode, 'samples', t.batches[0].attests.length);
  assert.equal(got.holds, false, `the honest run's own bundle HOLDS: signed frontMode ${built.result.frontMode}, claimed the signed ${built.result.outcome} ${built.result.score}; ${got.why}`);
});

test('#8447 a wrong price result signed with the constant front is still disputed: score one higher, outcome turned round', async () => {
  const { built, objectTo } = await priceRun();
  const truth = built.result;
  for (const key of ['front', 'frontOpenCents', 'frontCloseCents', 'frontMode']) assert.equal(truth[key], CONSTANT_FRONT[key], `the close signs the constant ${key}`);
  const turned = truth.outcome === 'FORFEIT' ? 'DELIVERED' : 'FORFEIT';
  for (const [name, wrong] of [['score one higher', { ...truth, score: truth.score + 1 }], ['outcome turned round', { ...truth, outcome: turned }]]) {
    const got = await objectTo(wrong);
    console.log('# WRONG', name, got.holds, got.step, got.why);
    assert.equal(got.holds, true, `${name}: the objection with the true run is refused: ${got.step} ${got.why}`);
    assert.equal(got.replayedRunId, got.claimedRunId, `${name}: the replay gives what the objector claims`);
    assert.notEqual(got.signedRunId, got.replayedRunId, `${name}: and not what was signed`);
  }
});
