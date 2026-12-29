// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TRUE PROOF ON ORANGE PILL RUN'S DAY ROUND AT A SEAT WITHOUT THE DAY'S LEVEL (kanban #7771, #5219): hosting the game or not, it cannot say -
// never "false", and nothing is kept, so the same seat says true once the level is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { coreForRound } from '../src/arbiter.js';
import { createProofJudge } from '../src/proof-judge.js';
import { replay } from '../src/replay.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { runId } from '../src/verdict.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { roundId, entryId, encodeRoundContract, encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeSlashProof, encodeFraudProof, joinSlashEvidence } from '../../arena-protocol/src/slash.js';
import { GAME as OPR1 } from '../../orange-pill-run/plugin/orange-pill-run-v1.js';
import { GAME as OPR2 } from '../../orange-pill-run/plugin/orange-pill-run-v2.js';
import { GAME as OPR3 } from '../../orange-pill-run/plugin/orange-pill-run-v3.js';
import { dayContract } from '../../arena-protocol/test/day-round-3990.test.js';
import { GENESIS_HASH } from './window-fixture.js';
const b32 = (n) => new Uint8Array(32).fill(n);
const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));
const level = (c, core) => ({ candles: day.candles, seed: sandboxFor(core).call('levelSeed', { candles: day.candles, roundId: toHex(roundId(c)), config: {} }).seed });

test('#7771 a true Orange Pill Run proof is never judged false by a seat without the day level', async () => {
  const a = await serve(openStore(), { plugins: [OPR1, OPR2, OPR3], port: 0 });
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'critic-7771-')), peers: [`http://127.0.0.1:${a.port}`] });
  try {
    const secrets = Array.from({ length: 7 }, (_, i) => b32(i + 1)), committee = secrets.map((s) => schnorr.getPublicKey(s));
    const contract = dayContract({ manifest: OPR3.manifest, nodes: committee }), rid = roundId(contract), beacon = b32(0x5e);
    const session = ed25519.utils.randomSecretKey(), point = new Uint8Array(33).fill(2);
    const entry = { roundId: rid, playerPubkey: schnorr.getPublicKey(b32(0x77)), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
      worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: point, feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
    const eid = entryId(entry); assert.equal(toHex(entryId(decodeEntryContract(encodeEntryContract(entry)))), toHex(eid));
    setDayLevelSource(level);
    const hosted = await a.judge.gameOf({ gameId: OPR3.gameId }), n = 400, words = Array.from({ length: n }, () => [0, 0, 0, 0, 0]);
    const run = replay({ ticks: words.map((w, i) => ({ tick: i, words: w })), liquidations: [], loads: [], samples: [], tapes: [] }, entry, { core: coreForRound(contract, rid, hosted), seedWord: seedWordForEntry(entry, beacon), hashTicks: [n] });
    assert.equal(run.ok, true, run.why);
    const input = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words, liquidations: [], loads: [] };
    const mark = { roundId: rid, entryId: eid, tick: n, stateHash: fromHex(run.hashes[0].stateHash), inputChainHash: batchId(input), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    const receipts = Buffer.concat(secrets.map((s, i) => { const r = { checkpointId: checkpointId(mark), receivedAtMs: 1234n, nodePubkey: committee[i] }; return Buffer.from(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), s))); }));
    const transcript = encodeTranscript({ roundId: rid, entryId: eid, batches: [input], marks: [joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session))] });
    const transcriptHash = transcriptHashFor(decodeTranscript(transcript), contract.protocolVersion);
    const lie = { roundId: rid, playerPubkey: entry.playerPubkey, transcriptHash, simCoreHash: contract.simCoreHash, nodePubkey: committee[0], outcome: 'DELIVERED', score: 1234 };
    const { bundle } = await buildObjectionBundle({ base: '', roundId: rid, entryId: eid, signedRunId: runId(lie), playerPubkey: entry.playerPubkey, claimed: { outcome: run.outcome || 'FAILED', score: run.score || 0 },
      transcript, receipts: new Uint8Array(receipts), protocolVersion: contract.protocolVersion });
    const evidence = joinSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: entry.playerPubkey, nodePubkey: committee[0], transcriptHash, signedResultId: resultId(lie), bondTxid: b32(0xbb), bondVout: 0 }),
      joinSignedResult(encodePlayerResult(lie), schnorr.sign(resultId(lie), secrets[0])));
    const bytes = encodeFraudProof({ evidence, contract: encodeRoundContract(contract), entry: encodeEntryContract(entry), bundle });
    // the wiring of server.js:8601-8639, its core read through the seat's own judge
    const judgeAt = (seat) => createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => ({ ok: true, committee }), censusOf: () => ({ ok: true, entries: [{ pubkey: committee[0], txid: b32(0xbb), vout: 0, advert: {} }] }),
      coreOf: () => null, coreFetch: async (c, r) => { const g = await seat.judge.gameOf(c); return g ? coreForRound(c, r, g) : null; }, beaconOf: () => ({ ok: true, hash: beacon }), replayRunOf: () => undefined });
    const say = async (j) => { const v = await (j.judge || j)(bytes); return { verdict: v.verdict, why: String(v.why).slice(0, 200) }; };
    const jb = judgeAt(b), ja = judgeAt(a);
    assert.equal((await say(judgeAt(a))).verdict, true, 'control: the proof is true');
    setDayLevelSource(() => null);           // what a seat that holds no certificate of the round answers (day-level.js levelHeld)
    for (const [who, j] of [['a seat that does not host the game', jb], ['a hosting seat', ja]]) for (const ask of ['first', 'second']) {
      const none = await say(j);
      assert.equal(none.verdict, undefined, `${who}, no level, ${ask} ask: ${JSON.stringify(none)}`);
      assert.match(none.why, /holds no level of that day round/, who);
    }
    setDayLevelSource(level);
    assert.equal((await say(jb)).verdict, true, 'not hosting: the level came, and no earlier word was kept');
    assert.equal((await say(ja)).verdict, true, 'hosting: the level came, and no earlier word was kept');
  } finally { setDayLevelSource(null); await b.close(); await a.close(); }
});
