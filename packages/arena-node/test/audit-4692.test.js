// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4692 (wf20 c1-game-play-1, malicious game author): THE SAME RUN SCORES DIFFERENTLY WITH AND WITHOUT ITS MARKS.
//
// core-driver.js replay() calls the core's stateHash(st) (and the v40 state walk) only at the ticks of the marks it is handed (and at hashAt
// ticks). The seats' close and re-run replay hand NO marks (verify.js: pool.submit options { roundRandomness } only); the objection check
// (objection-check.js), the arbiter's judgeProof/judgeRerunProof/judgeAuditProof and the round auditor replay the SAME transcript WITH every
// receipted mark. A core whose stateHash writes to the state (a counter of hashes taken, folded into the score) therefore scores the run S at
// every honest seat's close/re-run and S + (marks) in every objection/audit replay: the player's marks still reproduce (the client calls
// stateHash at the same ticks), so the objection's claimed run is "the replay's", it differs from the signed one and holds - against an
// honest committee that signed exactly what the close replay gave. The arbiter slashes on that held objection.
//
// Safe behaviour: the result a seat signs at its close is the result the objection/audit replay of the same inputs gives - a core's
// stateHash cannot change the run (it is called on a copy, or at the same ticks in every replay, or a core whose hash changes the state is
// refused).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { replay } from '../src/replay.js';

const dir = mkdtempSync(join(tmpdir(), 'wf20-c1-1-'));
// THE AUTHOR'S CORE: an ordinary counter whose stateHash also counts how often it was asked, and whose score includes that count
const SRC = `
function h32(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
function hex64(s) { let out = ''; for (let i = 0; i < 8; i++) out += h32(i + ':' + s).toString(16).padStart(8, '0'); return out; }
export const CORE = {
  name: 'peek counter',
  RUN_TICKS: 120,
  INPUT_WORDS: 5,
  start: (seedWord) => ({ seed: seedWord | 0, sum: 0, ticks: 0, peeks: 0 }),
  eventsOf: () => ({ count: { liquidations: 0, loads: 0 }, before() {} }),
  step(st, w) { if (st.ticks >= 120) return; st.sum = (st.sum + (w[0] | 0)) | 0; st.ticks++; },
  stateHash(st) { const h = hex64('pc:' + st.seed + ':' + st.sum + ':' + st.ticks); st.peeks++; return h; },
  result: (st) => ({ outcome: st.ticks < 120 ? null : 'DELIVERED', score: st.sum + st.peeks, heat: 0 }),
};
`;
const file = join(dir, 'peek-core.mjs');
writeFileSync(file, SRC);
const core = { name: 'peek', hash: createHash('sha256').update(SRC).digest('hex'), url: pathToFileURL(file).href, config: {} };

test('wf20-c1-1: one run of a core whose stateHash writes the state signs one score at the close and another in the objection replay', async () => {
  const { CORE } = await import(pathToFileURL(file).href);
  const entry = { joinTick: 0 };
  const ticks = Array.from({ length: 120 }, (_, i) => ({ tick: i, words: [1, 0, 0, 0, 0] }));
  const transcript = { ticks, liquidations: [], loads: [], samples: [], tapes: [] };
  // THE PLAYER'S CLIENT: it runs the core and publishes a mark (its state hash) every 20 ticks, as any client does
  const st = CORE.start(7);
  const marks = [];
  for (let i = 0; i < 120; i++) {
    CORE.step(st, ticks[i].words);
    if ((i + 1) % 20 === 0) marks.push({ tick: i + 1, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')) });
  }
  // THE SEAT'S CLOSE (and its re-run): the transcript, no marks
  const close = replay(transcript, entry, { core, seedWord: 7 });
  // THE OBJECTION / ARBITER / AUDITOR REPLAY of the same inputs: with the receipted marks
  const objection = replay(transcript, entry, { core, seedWord: 7, marks });
  console.log(`  FACTS wf20-c1-1: close ${close.ok} ${close.outcome} score ${close.score}; objection replay ${objection.ok} ${objection.outcome} score ${objection.score}, marks reproduced ${objection.agrees} (${objection.checked}/${marks.length})`);
  assert.equal(close.ok, true, close.why);
  assert.equal(objection.ok, true, objection.why);
  assert.equal(objection.agrees, true, 'the player\'s marks reproduce in the objection replay');
  assert.equal(objection.score, close.score,
    `the same inputs replay to score ${close.score} at the close (what every honest seat signs) and ${objection.score} in the objection replay that judges that signature`);
});

// THE SAME AT THE SEAT'S DOOR: the objection check (the one judgeProof replays before it slashes) holds against the run an honest seat signed
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { checkObjectionBundle, replayFormOf } from '../src/objection-check.js';
import { resultFrom, runId } from '../src/verdict.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor, GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { entryId as entryIdOf } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';

test('wf20-c1-1b: an objection to the honest committee\'s signed close of that run holds at the seat\'s door (the slash\'s precondition)', async () => {
  const { CORE } = await import(pathToFileURL(file).href);
  const b32 = (n) => new Uint8Array(32).fill(n);
  const session = ed25519.utils.randomSecretKey();
  const seatSk = b32(0x41), seatPk = schnorr.getPublicKey(seatSk);
  const roundId = b32(0x09);
  const entry = { roundId, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7),
    stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const eid = entryIdOf(entry);
  const contract = { simCoreHash: Uint8Array.from(Buffer.from(core.hash, 'hex')), protocolVersion: 40 };
  // THE PLAYER (the game's author) PLAYS: six batches of 20 ticks, a signed mark after each, every one receipted by the committee seat
  const st = CORE.start(7);
  const batches = [], marks = [];
  let prev = GENESIS, parent = NO_PREVIOUS, receipts = new Uint8Array(0);
  for (let k = 0; k < 6; k++) {
    const b = { roundId, entryId: eid, previousHash: prev, firstTick: 20 * k, ticks: Array.from({ length: 20 }, () => [1, 0, 0, 0, 0]), liquidations: [] };
    for (const w of b.ticks) CORE.step(st, w);
    prev = batchId(b); batches.push(b);
    const c = { roundId, entryId: eid, tick: 20 * (k + 1), stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')), inputChainHash: prev, previousHash: parent };
    parent = checkpointId(c);
    marks.push(joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), session)));
    const r = { checkpointId: checkpointId(c), nodePubkey: seatPk, receivedAtMs: 1000n + BigInt(k) };
    const rb = joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), seatSk));
    const all = new Uint8Array(receipts.length + rb.length); all.set(receipts); all.set(rb, receipts.length); receipts = all;
  }
  const tBytes = encodeTranscript({ roundId, entryId: eid, batches, marks });
  const t = decodeTranscript(tBytes);
  const th = transcriptHashFor(t, 40);
  // THE HONEST SEAT'S CLOSE: the canonical transcript replayed with no marks (verify.js close / re-run), signed
  const close = replay(replayFormOf(t), entry, { core: { ...core, runTicks: 120 }, seedWord: 7 });
  const built = resultFrom({ answer: close, contract, entry, transcript: { ...t, hash: th }, entryId: eid, nodePubkey: seatPk, stopped: true });
  assert.equal(built.ok, true, built.why);
  const signedRun = runId(built.result);
  // THE OBJECTION: claimed what the marked replay gives
  const objectorSk = b32(0x77);
  const objection = { roundId, playerPubkey: entry.playerPubkey, transcriptHash: th, signedResultId: signedRun, claimedOutcome: 'DELIVERED',
    claimedScore: built.result.score + 6, objectorPubkey: schnorr.getPublicKey(objectorSk), atMs: 5000n };
  const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), objectorSk), transcript: tBytes, receipts });
  const checked = await checkObjectionBundle({ bundle, roundId, entryId: eid, entry, contract, committee: [seatPk], signedResultId: signedRun,
    core: { ...core, runTicks: 120 }, roundRandomness: b32(1), verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
    replayRun: async (form, e, options) => replay(form, e, { ...options, seedWord: 7 }) });
  console.log(`  FACTS wf20-c1-1b: honest seat signed ${built.result.outcome} ${built.result.score}; objection holds=${checked.holds} step=${checked.step} - ${String(checked.why).slice(0, 220)}`);
  assert.equal(checked.holds, false, `an objection to the honest close of the run holds: ${checked.why}`);
});
