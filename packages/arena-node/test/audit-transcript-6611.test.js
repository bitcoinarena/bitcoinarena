// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN AUDIT IS JUDGED ON THE TRANSCRIPT ITS RUN WAS SIGNED OVER (kanban #6611). A result and a re-run name their transcript, an AUDIT only run ids: the judge
// holds the transcript of a proof against an AUDIT to the result with that run id. Over another transcript nobody is slashed, with no such result nobody
// is judged, and an auditor that vouched for a false run is judged guilty on the run's own transcript.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { auditAlpha, auditId, encodeAudit, vrfSecretFor } from '../../arena-protocol/src/auditor.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { NO_PREVIOUS, checkpointId, encodeCheckpoint, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { decodeRoundContract, encodeEntryContract, encodeRoundContract, entryId as entryIdOf, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { encodeCheckpointReceipt, joinSignedReceipt, receiptId } from '../../arena-protocol/src/receipt.js';
import { joinSignedResult } from '../../arena-protocol/src/result.js';
import { AUDIT_CONTRADICTED, encodeAuditSlashProof, encodeFraudProof, joinAuditSlashEvidence } from '../../arena-protocol/src/slash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { GENESIS, decodeTranscript, encodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { SUITE_SECP256K1_TAI, makeVrf } from '../../arena-protocol/src/vrf.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { resultOfRun } from '../src/arbiter.js';
import { agreedRunsOf } from '../src/audit-seat.js';
import { replayFormOf } from '../src/objection-check.js';
import { createProofJudge } from '../src/proof-judge.js';
import { replay } from '../src/replay.js';
import { resultFrom, runId, signResult } from '../src/verdict.js';
import { CORE, COUNTER } from './cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const bytesOfHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const config = { target: 1000, ticks: 120 };
const core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };
const replayRun = async (form, e, options) => replay(form, e, { ...options, seedWord: 7 });

/** `lie` is added to the score all seven seats sign: 0 the honest run. */
function signedRound(lie = 0) {
  const seatSks = Array.from({ length: 7 }, (_, i) => b32(0x41 + i)), committee = seatSks.map((s) => schnorr.getPublicKey(s));
  const START = BigInt(Date.now()) - 200000n;
  const contract = decodeRoundContract(encodeRoundContract({
    protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    gameId: b32(0x67), simCoreHash: bytesOfHex(core.hash), startTimeMs: START, entryCloseMs: START + 140000n, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 120, exposureReference: 1000, corridorHalfWidth: 40,
    spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: committee, creatorPubkey: b32(0x71),
  }));
  const roundId = roundIdOf(contract), session = ed25519.utils.randomSecretKey();
  const entry = { roundId, playerPubkey: schnorr.getPublicKey(b32(5)), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7),
    stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const entryId = entryIdOf(entry);
  const st = CORE.start(7, config), batches = [], marks = [], receipts = [];
  let prev = GENESIS, parent = NO_PREVIOUS;
  for (let k = 0; k < 6; k++) {
    const b = { roundId, entryId, previousHash: prev, firstTick: 20 * k, ticks: Array.from({ length: 20 }, () => [10, 0, 0, 0, 0]), liquidations: [] };
    for (const w of b.ticks) CORE.step(st, w);
    prev = batchId(b); batches.push(b);
    const c = { roundId, entryId, tick: 20 * (k + 1), stateHash: bytesOfHex(CORE.stateHash(st)), inputChainHash: prev, previousHash: parent };
    parent = checkpointId(c);
    marks.push(joinSigned(encodeCheckpoint(c), ed25519.sign(parent, session)));
    receipts.push(Buffer.concat(seatSks.map((sk, i) => {
      const r = { checkpointId: parent, nodePubkey: committee[i], receivedAtMs: 1000n + BigInt(k) };
      return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), sk));
    })));
  }
  // what GET /canonical and GET /receipts hand anyone, whole - or with everything after the first `n` marks left out (no key needed)
  const publicRun = (n = 6) => ({ transcript: encodeTranscript({ roundId, entryId, batches: batches.slice(0, n), marks: marks.slice(0, n) }), receipts: new Uint8Array(Buffer.concat(receipts.slice(0, n))) });
  const t = decodeTranscript(publicRun().transcript), transcriptHash = transcriptHashFor(t, 40);
  // THE HONEST CLOSE: the whole canonical run replayed and signed by all seven seats
  const close = replay(replayFormOf(t), entry, { core, seedWord: 7 });
  close.score += lie;
  const signed = seatSks.map((sk, i) => {
    const built = resultFrom({ answer: close, contract, entry, transcript: { ...t, hash: transcriptHash }, entryId, nodePubkey: committee[i], stopped: true });
    if (!built.ok) throw new Error(built.why);
    return { result: built.result, bytes: joinSignedResult(built.encoded, signResult(built.result, sk).signature) };
  });
  return { contract, contractBytes: encodeRoundContract(contract), roundId, committee, entry, entryBytes: encodeEntryContract(entry), entryId, publicRun,
    results: signed.map((s) => s.bytes), result: signed[0].result, runId: runId(signed[0].result) };
}

/** An auditor's AUDIT over the round's agreed runs, and a holder's judge asked about it over the first `marks` marks of the run. `serves` what the seats hand out. */
function audited({ lie = 0, serves = (w) => w.results } = {}) {
  const w = signedRound(lie), asked = [];
  const agreed = agreedRunsOf({ contract: w.contract, committee: w.committee, entries: [{ entryId: w.entryId, results: w.results }] });
  assert.equal(agreed.ok, true, agreed.why);
  // THE AUDIT over the agreed results, in time, signed by its node key
  const auditorSk = b32(0x21), auditorPk = schnorr.getPublicKey(auditorSk);
  const audit = { roundId: w.roundId, resultsHash: agreed.resultsHash, nodePubkey: auditorPk, atMs: BigInt(windowsOf(w.contract).openMs) + 1000n,
    vrfProof: vrf.prove(vrfSecretFor(auditorSk, secp256k1.Point), auditAlpha(w.roundId)), tickHash: b32(9) };
  const auditSig = schnorr.sign(auditId(audit), auditorSk);
  const bond = { txid: b32(0xa7), vout: 7 };
  const census = [{ pubkey: auditorPk, ...bond, advert: { nodePubkey: auditorPk } }];
  const judge = createProofJudge({ runResultOf: async (_c, _r, _e, id) => { asked.push(toHex(id)); return resultOfRun({ results: serves(w) }, id); }, committeeOf: () => ({ ok: true, committee: w.committee }), censusOf: () => ({ ok: true, entries: census }), coreOf: () => core,
    beaconOf: () => ({ ok: true, hash: b32(1) }), replayRunOf: () => replayRun, auditSetOf: () => ({ eligible: new Map([[toHex(auditorPk), 1n]]), total: 1n }), vrf });

  const objectorSk = b32(0x77);
  const proofOver = (marks, claimedOutcome, claimedScore) => {
    const { transcript, receipts } = w.publicRun(marks), th = transcriptHashFor(decodeTranscript(transcript), 40);
    const objection = { roundId: w.roundId, playerPubkey: w.entry.playerPubkey, transcriptHash: th, signedResultId: w.runId, claimedOutcome, claimedScore,
      objectorPubkey: schnorr.getPublicKey(objectorSk), atMs: audit.atMs };
    const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), objectorSk), transcript, receipts });
    const proof = encodeAuditSlashProof({ roundId: w.roundId, entryId: w.entryId, playerPubkey: w.entry.playerPubkey, nodePubkey: auditorPk, auditId: auditId(audit),
      contradictedRunId: w.runId, transcriptHash: th, bondTxid: bond.txid, bondVout: bond.vout });
    return encodeFraudProof({ evidence: joinAuditSlashEvidence(proof, encodeAudit(audit), auditSig, agreed.runs), contract: w.contractBytes, entry: w.entryBytes, bundle });
  };
  return { w, asked, judged: (...a) => judge(proofOver(...a)) };
}

test('an AUDIT of an honest run: no slash over the whole transcript, none over one with its last marks left out', async () => {
  const { w, asked, judged } = audited();
  assert.deepEqual([w.result.outcome, w.result.score], ['DELIVERED', 1200], 'all seven seats signed the honest run');
  const whole = await judged(6, 'FAILED', 1000);
  assert.equal(whole.verdict, false, whole.why);
  const cut = await judged(5, 'FAILED', 1000);
  assert.equal(cut.verdict, false, cut.why);
  assert.match(cut.why, /not the one the vouched run was signed over/);
  assert.deepEqual([...new Set(asked)], [toHex(w.runId)]);
});

test('an AUDIT of a run every seat signed falsely is judged guilty on the run\'s own transcript, and on no other', async () => {
  const { judged } = audited({ lie: 7 });
  const guilty = await judged(6, 'DELIVERED', 1200);
  assert.equal(guilty.verdict, true, guilty.why);
  assert.equal(guilty.held.offence, AUDIT_CONTRADICTED);
  assert.equal((await judged(5, 'FAILED', 1000)).verdict, false);
});

test('with no result of the audited run, or another one in its place, the judge says nothing', async () => {
  const other = signedRound(3);
  for (const serves of [() => [], () => other.results]) {
    const cut = await audited({ serves }).judged(5, 'FAILED', 1000);
    assert.equal(cut.verdict, undefined, cut.why);
    assert.match(cut.why, /which transcript that run was signed over/);
  }
});
