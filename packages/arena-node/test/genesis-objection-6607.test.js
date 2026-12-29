// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN OBJECTION SCORES A RUN THAT COMMITS TO NO INPUT AS THE CLOSE DOES (kanban #6607). From protocol 34 a run whose carried marks name GENESIS is FORFEIT,
// score 0, at every seat (#3762), over a transcript of marks and no batches. The inputs beside such a transcript are ones no mark commits to: they are
// not scored, at the seat's door and at a bond holder's judge. A seat that signed those inputs' score instead is contradicted by the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, contractFor, say, opts, wait, RANDOMNESS, presentDay } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { resultFinality } from '../src/finality.js';
import { checkObjectionBundle } from '../src/objection-check.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { createProofJudge } from '../src/proof-judge.js';
import { coreForRound, judgeProof } from '../src/arbiter.js';
import { replay } from '../src/replay.js';
import { resultFrom, runId, signResult } from '../src/verdict.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor, GENESIS } from '../../arena-protocol/src/transcript.js';
import { decodePlayerResult, splitSignedResult, joinSignedResult } from '../../arena-protocol/src/result.js';
import { encodeSlashProof, joinSlashEvidence, encodeFraudProof } from '../../arena-protocol/src/slash.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';
import { CORE, COUNTER } from './cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);

test('two seats: an objection to the FORFEIT 0 of a run whose marks name GENESIS is refused at POST /objection and by the judge', async () => {
  const mk = (db) => serve(db, { plugins: HOSTED, port: 0, ...opts, finality: { everyMs: 100 } });
  const seats = [];
  try {
    const a = await mk(openStore(':memory:')); seats.push(a);
    const b = await mk(openStore(':memory:')); seats.push(b);
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const base = { ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), seats.map((d) => `http://127.0.0.1:${d.port}`)), stakeMsat: 0n, federationId: new Uint8Array(32) };
    const c = { ...presentDay(base, testNow() + 5000), protocolVersion: 34 }, rid = roundId(c);
    for (const d of seats) {
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
      assumeAssigned(d.round, rid, c.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: 0, worldSecret: WINNER.worldSecret, vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of seats) assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
    // THE PLAYER: honest batches, and marks that all name GENESIS as their input head
    const st = init(seedWordForEntry(entry, RANDOMNESS));
    const now = () => Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16)));
    const mark = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    let prev = GENESIS_HASH, parent = NO_PREVIOUS;
    for (let from = 0; from < 120; from += 60) {
      const ticks = Array.from({ length: 60 }, (_, t) => wordsAt(from + t));
      for (const w of ticks) step(st, ...w);
      const bt = { roundId: rid, entryId: eid, previousHash: prev, firstTick: from, ticks, liquidations: [] };
      const m = { roundId: rid, entryId: eid, tick: from + 60, stateHash: now(), inputChainHash: GENESIS_HASH, previousHash: parent, sessionPubkey: entry.sessionPubkey };
      for (const x of [signedBatchOf(bt, (id) => ed25519.sign(id, session)), mark(m)]) for (const d of seats) await say(d.port, x);
      prev = batchId(bt); parent = checkpointId(m);
      await wait(300);
    }
    for (const d of seats) assert.equal(await say(d.port, `close ${toHex(rid)}`), 'closed');
    const agreed = () => { try { return resultFinality(a.round, rid, eid).runId; } catch { return null; } };
    for (const t = Date.now(); Date.now() - t < 10000 && !(a.round.results(rid, eid).length === 2 && agreed()); await wait(100));
    const honest = a.round.results(rid, eid).map((r) => ({ bytes: new Uint8Array(r.bytes), body: decodePlayerResult(splitSignedResult(new Uint8Array(r.bytes)).body) }));
    assert.deepEqual(honest.map((h) => `${h.body.outcome}/${h.body.score}`), ['FORFEIT/0', 'FORFEIT/0'], 'precondition: both honest seats signed what protocol 34 requires');

    // of public bytes: the canonical transcript, the receipts and GET /replay/transcript's inputs. The replay's own answer is the claim.
    const contract = c, core = coreForRound(contract, rid, HOSTED);
    const run = replay(a.round.transcript(rid, eid), entry, { core, roundRandomness: RANDOMNESS });
    const claim = resultFrom({ answer: run, contract, entry, transcript: a.round.canonicalTranscript(rid, eid), entryId: eid, nodePubkey: b32(0), stopped: true });
    assert.equal(claim.ok, true, claim.why);
    const { bundle } = await buildObjectionBundle({ base: `http://127.0.0.1:${a.port}`, roundId: rid, entryId: eid, signedRunId: runId(honest[0].body), playerPubkey: entry.playerPubkey,
      claimed: { outcome: claim.result.outcome, score: claim.result.score }, protocolVersion: 34 });

    // A BONDED HOLDER'S JUDGE, on the complete proof against each honest seat
    const bondTxid = b32(0xb0);
    const judge = createProofJudge({ committeeOf: () => ({ ok: true, committee: seats.map((s) => s.round.pubkey) }),
      censusOf: () => ({ ok: true, entries: seats.map((s) => ({ pubkey: s.round.pubkey, txid: bondTxid, vout: 0, advert: {} })) }),
      coreOf: (k, r) => coreForRound(k, r, HOSTED), beaconOf: () => ({ ok: true, hash: RANDOMNESS }), replayRunOf: () => async (form, e, o) => replay(form, e, o) });
    const verdicts = [];
    for (const h of honest) {
      const proof = encodeSlashProof({ roundId: rid, playerPubkey: entry.playerPubkey, nodePubkey: h.body.nodePubkey, transcriptHash: h.body.transcriptHash,
        signedResultId: signResult(h.body, a.round.identity.secret).resultId, bondTxid, bondVout: 0 });
      const v = await judge(encodeFraudProof({ evidence: joinSlashEvidence(proof, h.bytes), contract: encodeRoundContract(c), entry: encodeEntryContract(entry), bundle }));
      verdicts.push(v.verdict); console.log(`  FACTS judge: ${v.verdict} ${v.held ? v.held.offence : ''} - ${String(v.why).slice(0, 200)}`);
    }
    const r = await fetch(`http://127.0.0.1:${a.port}/objection?round=${toHex(rid)}&entry=${toHex(eid)}`, { method: 'POST', body: bundle });
    const said = await r.text(), state = resultFinality(a.round, rid, eid).state;
    console.log(`  FACTS door: ${r.status} ${said.slice(0, 200)}; the entry is now ${state}`);
    assert.deepEqual({ slashed: verdicts.map((v) => v === true), objectionTaken: r.status === 201 }, { slashed: [false, false], objectionTaken: false },
      'the FORFEIT 0 protocol 34 requires was overturned by inputs no mark commits to');
  } finally { for (const d of seats) { try { await d.close(); } catch { /* closing */ } } }
});

/** What a holder's judge says to the signer of `signs` over a run whose marks name GENESIS while its uncommitted inputs win, objected to with `claims`. */
async function judgedAt(protocolVersion, signs, claims, empty = null) {
  const config = { target: 1000, ticks: 120 }, core = { name: COUNTER.name, hash: COUNTER.hash, url: COUNTER.url, config, runTicks: 120 };
  const session = ed25519.utils.randomSecretKey(), seatSk = b32(0x41), seatPk = schnorr.getPublicKey(seatSk), rid = b32(0x0a);
  const entry = { roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  const eid = entryId(entry), contract = { simCoreHash: Uint8Array.from(Buffer.from(core.hash, 'hex')), protocolVersion };
  // `empty` (kanban #7199): so many batches of no ticks and one mark at tick 0 that names the last of them, and no inputs beside them
  const batches = [];
  for (let k = 0; k < (empty || 0); k++) batches.push({ roundId: rid, entryId: eid, previousHash: k ? batchId(batches[k - 1]) : GENESIS, firstTick: 0, ticks: [], liquidations: [], loads: [] });
  const st = CORE.start(7, config), ticks = Array.from({ length: 120 }, (_, t) => ({ tick: t, words: [10, 0, 0, 0, 0] })), marks = [], receipts = [];
  let parent = NO_PREVIOUS;
  for (let t = empty === null ? 1 : 0; t <= (empty === null ? 120 : 0); t++) {
    if (t) CORE.step(st, [10, 0, 0, 0, 0]);
    if (t % 20) continue;
    const m = { roundId: rid, entryId: eid, tick: t, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')), inputChainHash: batches.length ? batchId(batches.at(-1)) : GENESIS, previousHash: parent };
    parent = checkpointId(m); marks.push(joinSigned(encodeCheckpoint(m), ed25519.sign(parent, session)));
    const r = { checkpointId: parent, nodePubkey: seatPk, receivedAtMs: 1000n };
    receipts.push(...joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), seatSk)));
  }
  const transcript = encodeTranscript({ roundId: rid, entryId: eid, batches, marks }), t = decodeTranscript(transcript), th = transcriptHashFor(t, protocolVersion);
  const built = resultFrom({ answer: { ok: true, ...signs, coreHash: core.hash }, contract, entry, transcript: { ...t, hash: th }, entryId: eid, nodePubkey: seatPk, stopped: true });
  assert.equal(built.ok, true, built.why);
  const inputs = { ticks, liquidations: [], loads: [], samples: [], tapes: [] }, run = replay(inputs, entry, { core, seedWord: 7 });
  assert.equal(run.outcome, 'DELIVERED', 'fixture: the uncommitted inputs are a winning run');
  const { bundle } = await buildObjectionBundle({ base: 'http://unused', fetcher: async () => new Response('this node holds no transcript of that run', { status: 404 }), roundId: rid, entryId: eid, signedRunId: runId(built.result), playerPubkey: entry.playerPubkey, protocolVersion,
    claimed: claims, transcript, receipts: Uint8Array.from(receipts), inputs: empty !== null ? null : new TextEncoder().encode(JSON.stringify(inputs)) });
  const bond = { txid: b32(0xb0), vout: 0 }, signed = signResult(built.result, seatSk);
  const proof = encodeSlashProof({ roundId: rid, playerPubkey: entry.playerPubkey, nodePubkey: seatPk, transcriptHash: th, signedResultId: signed.resultId, bondTxid: bond.txid, bondVout: 0 });
  const audited = await checkObjectionBundle({ bundle, roundId: rid, entryId: eid, entry, contract, committee: [seatPk], signedResultId: runId(built.result), core, roundRandomness: b32(1),
    verify: (s, m, p) => schnorr.verify(s, m, p), hashTicks: [30], replayRun: async (form, e, o) => replay(form, e, { ...o, seedWord: 7 }) });
  const at30 = replay(inputs, entry, { core, seedWord: 7, hashTicks: [30] }).hashes[0].stateHash;
  const held = await judgeProof({ evidence: joinSlashEvidence(proof, joinSignedResult(built.encoded, signed.signature)), bundle, entry, entryId: eid, contract, committee: [seatPk], advert: { nodePubkey: seatPk },
    bondOutpoint: bond, core, roundRandomness: b32(1), replayRun: async (form, e, o) => replay(form, e, { ...o, seedWord: 7 }) });
  return { held, run, audited, at30 };
}
const FORFEITS = { outcome: 'FORFEIT', score: 0 }, WINS = { outcome: 'DELIVERED', score: 1200 };

for (const v of [34, 40, 42]) test(`protocol ${v}: the FORFEIT 0 of a run whose marks commit to no input is no offence, and the signer of its uncommitted score is guilty`, async () => {
  const honest = await judgedAt(v, FORFEITS, WINS);
  assert.equal(honest.run.score, WINS.score, 'fixture: the score the uncommitted inputs give');
  assert.equal(honest.held.slashed, false, `the honest FORFEIT 0 is judged ${honest.held.offence}`);
  assert.match(honest.held.why, /the replay gives FORFEIT 0/);
  const guilty = await judgedAt(v, WINS, FORFEITS);
  assert.equal(guilty.held.slashed, true, guilty.held.why);
  assert.equal(guilty.held.offence, 'REPLAY_CONTRADICTS');
});

test('protocol 33: such a run is still judged by its inputs, as its seats closed it', async () => {
  const signedWrong = await judgedAt(33, FORFEITS, WINS);
  assert.equal(signedWrong.held.slashed, true, signedWrong.held.why);
});

test('an auditor of such a run agrees with the FORFEIT 0 and gets the state of the stored run at its tick, as the seats read it', async () => {
  const { audited, at30 } = await judgedAt(42, FORFEITS, FORFEITS);
  assert.equal(audited.replayedRunId, audited.signedRunId);
  assert.ok(at30);
  assert.equal(audited.replayed.hashes[0].stateHash, at30, 'without it the whole round is left unaudited (round-auditor.js finish)');
});

for (const empty of [0, 1, 3]) test(`kanban #7199: over one mark and ${empty} batches of no ticks a wrong signature can be objected to, and FORFEIT 0 cannot`, async () => {
  const guilty = await judgedAt(42, WINS, FORFEITS, empty);
  assert.equal(guilty.held.slashed, true, guilty.held.why);
  const honest = await judgedAt(42, FORFEITS, WINS, empty);
  assert.equal(honest.held.slashed, false);
  assert.match(honest.held.why, /the replay gives FORFEIT 0/);
});
