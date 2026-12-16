// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4625 (audit wf20 c0-collusion-play-1): GAP IN #3318 (its fix bars only head-to-head entries). A REPLAY-GAME PLAYER MANUFACTURES §16'S OUTAGE REFUND.
// POST /first-mark takes the player's own first mark (and its batch), answers a receipt and hands it on to NOBODY (only the /play door
// forwards). So the player POSTs his on-time first mark to the seats one short of the threshold (1 of 2 here; 4 of 7 on 5-of-7, or 2 honest
// seats plus 2 colluding seats), plays, and - when the start of the run goes badly - POSTs the same first mark to every other seat, all of
// them up the whole time, with a mark he signed himself past the start line as entryVoid {kind:'mark'} "evidence". lateEvidenceHere takes
// the self-signed mark, receiptsKnownOf finds needed-1 receipts at the peers, voidHere counts the seat itself as the one 'late' seat, and
// outageOutcome answers ENTRY_VOID: a refund the player chose after seeing his run (§13C: "a player cannot manufacture a refund").
// A good run instead gets the first mark posted on time to the rest and is carried as usual.
// SAFE: a seat that was up and never offered the first mark by a holder records no ENTRY_VOID on the player's own word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { testNow, skipTo, skipBy } from './test-clock.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from './cores/counter.js';
import { assumeAssigned } from './assignment.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, splitSignedBatch, encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, decodeCheckpoint, splitSigned, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { CLOCK } from './block-clock.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { OBJECTION_WINDOW_MS } from '../../arena-protocol/src/window.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
// THE window-fixture.js HELPERS THIS TEST NEEDS, without its Next Block imports (packages/nextblock is not in this tree)
const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => new Uint8Array(randomBytes(n));
const RANDOMNESS = b32(0x9b);
const BEACON = { hash: RANDOMNESS, height: 900001, timeMs: 900n };
const GENESIS_HASH = (await import('../../arena-protocol/src/transcript.js')).GENESIS;
const WINDOW_MS = 3000;
const WINNER = { name: 'winner', key: b32(0x0a), worldSecret: fromHex(`01${'00'.repeat(30)}6d`) };
const wordsAt = () => [65536, 0, 0, 0, 0];   // as the fixture tape's throttle word: the counter run DELIVERS
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function presentDay(contract, endMs) {
  const shift = BigInt(endMs) - roundEndMs(contract);
  return { ...contract, committeeTimeMs: contract.committeeTimeMs + shift, startTimeMs: contract.startTimeMs + shift, entryCloseMs: contract.entryCloseMs + shift };
}
const contractFor = (nodes, _w, publicationRelays = []) => ({
  startDeadlineTicks: 90, networkId: NETWORK_ID_REGTEST, censusConfirmations: 1,
  gameVerifySlots: nodes.length, settlementSlots: nodes.length, startTimeMs: 60500n,
  entryCloseMs: 2000n, objectionWindowMs: OBJECTION_WINDOW_MS, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays, donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});
const say = (port, message) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  ws.on('open', () => ws.send(message));
  ws.on('message', (d, bin) => { resolve(bin ? new Uint8Array(d) : d.toString()); ws.close(); });
  ws.on('error', reject);
});
const beaconFor = (q) => ({ ...BEACON, timeMs: q && q.contract && typeof q.contract.committeeTimeMs === 'bigint' ? q.contract.committeeTimeMs + 400n : BEACON.timeMs });
const opts = { funded: () => true, randomnessFor: beaconFor, windowChain: CLOCK.chainView(), roundClock: testNow };


const [LOW] = CONFIGS;

async function setup() {
  const mk = () => serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
  let a, b;
  const close = async () => { if (a) try { await a.close(); } catch { /* down */ } if (b) try { await b.close(); } catch { /* down */ } };
  // kanban #5164: a setup that throws closes the seats it started, or their servers hold the test file open forever
  try {
    a = await mk(); b = await mk();
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      gameId: COUNTER_GAME_ID, stakeMsat: 0n, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90 }, testNow() + 3000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, rid, c.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of [a, b]) assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
    const ad = COUNTER.adapter;
    const st = ad.start(seedWordForEntry(entry, RANDOMNESS), LOW.config);
    const hashNow = () => fromHex(ad.stateHash(st));
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const words = (from) => Array.from({ length: 60 }, (_, t) => wordsAt(from + t));
    for (let t = 0; t < 60; t++) ad.step(st, wordsAt(t));
    const b1 = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words(0), liquidations: [] };
    const m1 = { roundId: rid, entryId: eid, tick: 60, stateHash: hashNow(), inputChainHash: batchId(b1), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    for (let t = 60; t < 120; t++) ad.step(st, wordsAt(t));
    const b2 = { roundId: rid, entryId: eid, previousHash: batchId(b1), firstTick: 60, ticks: words(60), liquidations: [] };
    const m2 = { roundId: rid, entryId: eid, tick: 120, stateHash: hashNow(), inputChainHash: batchId(b2), previousHash: checkpointId(m1), sessionPubkey: entry.sessionPubkey };
    const sb = (x) => signedBatchOf(x, (id) => ed25519.sign(id, session));
    return { session, a, b, c, rid, eid, played: ad.result(st), B1: sb(b1), M1: sign(m1), B2: sb(b2), M2: sign(m2),
      close };
  } catch (e) { await close(); throw e; }
}



const post = async (d, body) => { const r = await fetch(`http://127.0.0.1:${d.port}/first-mark`, { method: 'POST', body: JSON.stringify(body) });
  let j; const t = await r.text(); try { j = JSON.parse(t); } catch { j = { text: t.slice(0, 120) }; } return { status: r.status, ...j }; };

async function attack(w, { forwardFromA }) {
  const { batch: b1, signature: sig1 } = splitSignedBatch(w.B1);
  const firstId = checkpointId(decodeCheckpoint(splitSigned(w.M1).body));
  const peersA = w.a.verifier.peers;
  if (!forwardFromA) w.a.verifier.peers = [];   // A hands the first mark on to nobody (as before the fix); B still reads A's receipts
  // 1. the player's on-time first mark (tick 60, line 90) to seat A only, by POST /first-mark
  const atA = await post(w.a, { mark: toHex(w.M1), batches: [toHex(encodeInputBatch(b1))], signatures: [toHex(sig1)] });
  await wait(1500);
  w.a.verifier.peers = peersA;
  const bHeldAfterA = w.b.round.holdsMark(firstId);
  // 2. the run went badly: the same first mark to seat B (up all along), with his own mark at tick 120 as the "evidence"
  const atB = await post(w.b, { mark: toHex(w.M1), entryVoid: { kind: 'mark', evidence: toHex(w.M2) } });
  await wait(500);
  const v = w.b.round.entryVoid(w.eid);
  const facts = { atA: { status: atA.status, receipt: !!atA.receipt, why: atA.why }, bHeldAfterA, receiptsAtA: w.a.round.receiptCount(firstId),
    atB: { status: atB.status, entryVoid: !!atB.entryVoid, why: String(atB.why || '').slice(0, 160) },
    voidAtB: v ? { why: String(v.why).slice(0, 200), learned: v.learned, evidenceKind: v.evidenceKind } : null, voidAtA: !!w.a.round.entryVoid(w.eid) };
  console.log('  FACTS kanban #4625:', JSON.stringify(facts));
  return facts;
}

test('kanban #4625: a first mark taken at POST /first-mark is handed on, so the up seat takes it and records no ENTRY_VOID', { timeout: 110000 }, async () => {
  const w = await setup();
  try {
    const facts = await attack(w, { forwardFromA: true });
    assert.equal(facts.atA.status, 200, `setup: the player's first mark was not taken at A: ${JSON.stringify(facts)}`);
    assert.equal(facts.bHeldAfterA, true, `A took the first mark at POST /first-mark and handed it on to nobody: ${JSON.stringify(facts)}`);
    assert.equal(facts.voidAtB, null, `seat B, up the whole time, recorded ENTRY_VOID on the player's own self-signed late mark: ${JSON.stringify(facts)}`);
  } finally { await w.close(); }
});

test('kanban #4625: an up seat never offered the first mark records no ENTRY_VOID from the player\'s self-signed late mark', { timeout: 110000 }, async () => {
  const w = await setup();
  try {
    const facts = await attack(w, { forwardFromA: false });
    assert.equal(facts.atA.status, 200, `setup: the player's first mark was not taken at A: ${JSON.stringify(facts)}`);
    assert.equal(facts.bHeldAfterA, false, `setup: A handed the first mark on: ${JSON.stringify(facts)}`);
    assert.equal(facts.voidAtB, null, `seat B, up the whole time and never offered the first mark, recorded ENTRY_VOID (the §16 outage refund) on the player's own self-signed late mark: ${JSON.stringify(facts)}`);
  } finally { await w.close(); }
});
