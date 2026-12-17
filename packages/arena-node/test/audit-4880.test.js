// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4880 - wf20 e0-seat-play-1 (attack audit 2.0, one malicious seat): ONE SEAT SIGNS THE STOPPED TRANSCRIPT AT ONCE, AND AN HONEST SEAT DROPS THE
// PLAYER'S OWN FINAL MARK (#3224's stoppedElsewhere). Fixture as wf20-c0-longrun-play-1 (window-fixture.js without Next Block).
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
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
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

const look = (w, d) => ({
  results: [...new Set(d.round.results(w.rid, w.eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))],
  signers: new Set(d.round.results(w.rid, w.eid).map((r) => toHex(r.nodePubkey))).size,
  finality: resultFinality(d.round, w.rid, w.eid).state });

// ATTACK: seat A (malicious, modified code) holds the player's final mark and serves it to peers (#peerFinalMark), but signs the STOPPED
// transcript (FAILED at the last carried mark) at once at its close - no HELD_FINAL_ASK_MS hold, the round clock not moved at all. Honest
// seat B holds every input, takes A's copy of the player's own signed final mark, replays DELIVERED - and then (#3224's stoppedElsewhere)
// sees one peer's stopped result, at any time, from any one seat, and drops the mark: it signs FAILED too. On 7 seats every seat the final
// mark missed follows the one seat: the honest winner's DELIVERED run gets FAILED (or no quorum, VOID).
// SAFE: a stopped result a peer signed before any seat's hold could have run out (round clock < close + 2 x HELD_FINAL_ASK_MS) does not
// make an honest seat drop the player's own signed final mark: B signs DELIVERED.
test('wf20-e0-seat-play-1 one seat signing the stopped transcript at once does not make an honest seat drop the final mark', { timeout: 110000 }, async () => {
  const w = await setup();
  try {
    for (const d of [w.a, w.b]) { await say(d.port, w.B1); await say(d.port, w.M1); }
    await wait(300);
    for (const d of [w.a, w.b]) await say(d.port, w.B2);
    await say(w.a.port, w.M2);                         // the last mark reaches A only; B holds every input
    await wait(300);
    assert.equal(await say(w.a.port, `close ${toHex(w.rid)}`), 'closed');
    for (let t = Date.now(); Date.now() - t < 5000 && !(w.a.verifier.pendingSeen && w.a.verifier.pendingSeen.size); await wait(100));
    assert.ok(w.a.verifier.pendingSeen && w.a.verifier.pendingSeen.size, 'seat A never held its close for the final mark');
    // THE MALICIOUS SEAT'S MODIFIED CODE: its hold "ran out" long ago - the round clock is NOT advanced
    for (const k of w.a.verifier.pendingSeen.keys()) w.a.verifier.pendingSeen.set(k, { round: -1e15, here: 0 });
    for (let t = Date.now(); Date.now() - t < 15000 && !look(w, w.a).signers; await wait(100));
    const aFirst = look(w, w.a);
    assert.ok(aFirst.results.length, `seat A did not sign: ${JSON.stringify(aFirst)}`);
    assert.equal(await say(w.b.port, `close ${toHex(w.rid)}`), 'closed');   // honest B closes right after, on the same round clock
    for (let t = Date.now(); Date.now() - t < 25000 && !w.b.round.results(w.rid, w.eid).some((r) => toHex(r.nodePubkey) === toHex(w.b.round.pubkey)); await wait(200));
    await wait(1000);
    const own = (d) => d.round.results(w.rid, w.eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
      .map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; });
    const facts = { played: w.played, a: own(w.a), b: own(w.b), bHoldsFinalMark: w.b.round.holdsMark(checkpointId(decodeCheckpoint(splitSigned(w.M2).body))) };
    console.log('  FACTS (wf20-e0-seat-play-1):', JSON.stringify(facts));
    assert.ok(facts.b.length === 1, `honest B signed: ${JSON.stringify(facts)}`);
    assert.match(facts.b[0], /^DELIVERED\//, `honest B dropped the player's own final mark on one seat's instant stopped result and signed ${facts.b[0]}: ${JSON.stringify(facts)}`);
  } finally { await w.close(); }
});
