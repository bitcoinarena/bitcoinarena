// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7651: THE START DOOR SIGNS NO WALK-AWAY WHILE A SEAT STILL TAKES HIS FIRST MARK. The door signed at the start deadline + 5 s, a first mark was
// taken until twice the deadline + 600 ticks: who came between was FORFEIT, or nobody's (no quorum). Seven real seats, a stake
// seen, the door's own sweep. Here the deadline is 90 ticks: the old door at 6.5 s, the last first mark at 13 s, the new door at 18 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { testNow, skipTo, skipBy, holdClock, releaseClock } from './test-clock.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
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
const WINDOW_MS = 3000, STAKE = 100000n;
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

async function setup(oldDoors = [], n = 7) {
  const mk = (i) => serve(openStore(':memory:'), { doorSweepMs: 100, doorLineFromMs: oldDoors.includes(i) ? Infinity : 0, plugins: [COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
  const seats = [];
  const close = async () => { await Promise.all(seats.map((d) => d.close().catch(() => { /* down */ }))); };
  // kanban #5164: a setup that throws closes the seats it started, or their servers hold the test file open forever
  try {
    for (let i = 0; i < n; i++) seats.push(await mk(i));
    for (const d of seats) { const there = seats.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`); d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const c = presentDay({ ...contractFor(seats.map((d) => d.round.pubkey), BigInt(WINDOW_MS), seats.map((d) => `http://127.0.0.1:${d.port}`)),
      gameId: COUNTER_GAME_ID, stakeMsat: STAKE, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90,
      protocolVersion: 39, entryCloseMs: 60500n + 40000n }, testNow() + 45000);
    const rid = roundId(c);
    for (const d of seats) {
      d.round.open(c);
      assumeAssigned(d.round, rid, c.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: STAKE, feeMsat: entryFeeMsat(STAKE, 1000), donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    // a stake each seat has seen held: the sweep passes free rounds over
    for (const d of seats) { d.round.enter(entry, { accepted: true, stakeLockHeld: true }); d.round.putStakeSeen({ entryId: eid, paidMsat: STAKE, atMs: testNow() }); }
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
    return { session, seats, m2, sign, c, rid, eid, played: ad.result(st), B1: sb(b1), M1: sign(m1), B2: sb(b2), M2: sign(m2),
      close };
  } catch (e) { await close(); throw e; }
}



import { lastFirstMarkMs } from '../src/round.js';
const outcomes = (w) => w.seats.map((d) => d.round.results(w.rid, w.eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey)).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body).outcome)[0] || null);
const at = (w, ms) => skipTo(Number(w.c.startTimeMs) + ms);
const all = (w, m) => Promise.all(w.seats.map(async (d) => { const a = await say(d.port, m); return a instanceof Uint8Array ? 'receipt' : String(a); }));
const until = async (f, ms) => { for (const stop = Date.now() + ms; Date.now() < stop && !f(); await wait(50)); return f(); };
const run = async (w) => { await all(w, w.B1); const first = await all(w, w.M1); await all(w, w.B2); await all(w, w.M2); return first; };
const closed = async (w, ms = 40000) => { await Promise.all(w.seats.map((d) => say(d.port, `close ${toHex(w.rid)}`))); await until(() => w.seats.every((d) => d.round.results(w.rid, w.eid).length === 7), ms);
  const got = { signed: outcomes(w), finality: w.seats.map((d) => resultFinality(d.round, w.rid, w.eid).state) }; console.log('  FACTS #7651:', JSON.stringify(got)); return got; };
const seven = (x) => Array(7).fill(x), count = (l, x) => l.filter((y) => y === x).length;
const scene = (name, f, oldDoors = []) => test(name, { timeout: 110000 }, async () => { const w = await setup(oldDoors); try { await f(w); } finally { await w.close(); } });

scene('#7651: a first mark a second before its last moment is taken by every seat, and no door has signed: DELIVERED by all seven', async (w) => {
  // 2 x 90 + 600 ticks; the mark here is at tick 60, whose own last moment is 0.5 s earlier
  const last = lastFirstMarkMs(w.c, 0) - Number(w.c.startTimeMs); assert.ok(last > 12950 && last <= 13000, String(last));
  holdClock();                                          // a slow machine does not carry the player past the last moment (kanban #7750)
  at(w, 10000); await wait(1500);                       // fifteen sweeps, past the old door
  assert.deepEqual(outcomes(w), seven(null));
  assert.deepEqual(await run(w), seven('receipt'));
  releaseClock();
  assert.deepEqual((await closed(w)).signed, seven('DELIVERED'));
});
scene('#7651: a first mark past the last moment is taken by no seat, and the door signs FORFEIT at all seven, before any close', async (w) => {
  holdClock();                                          // the door is not due while the clock stands (kanban #7750)
  at(w, 14500); const first = await run(w);
  assert.ok(first.every((x) => /ticks behind the round's clock/.test(x)), first[0]);
  assert.deepEqual(outcomes(w), seven(null));
  at(w, 18100); assert.ok(await until(() => count(outcomes(w), 'FORFEIT') === 7, 20000), JSON.stringify(outcomes(w)));
  releaseClock();
  assert.deepEqual((await closed(w)).signed, seven('FORFEIT'));
});
for (const [n, want] of [[2, 'DELIVERED'], [3, null], [4, null], [5, 'FORFEIT']]) scene(`#7651, a roll half done, ${n} old doors: a player who starts between the two lines is ${want || 'agreed on by nobody'} (today FORFEIT)`, async (w) => {
  holdClock();                                          // the doors of the new line are not due while the clock stands, however slow the machine (kanban #7750)
  at(w, 9000); assert.ok(await until(() => count(outcomes(w), 'FORFEIT') === n, 20000), JSON.stringify(outcomes(w)));
  await run(w); releaseClock(); const got = await closed(w, 15000);
  assert.equal(count(got.signed, 'FORFEIT'), n);
  if (want === 'DELIVERED') assert.equal(count(got.signed, 'DELIVERED'), 5);
  if (want === null) assert.ok(count(got.signed, 'DELIVERED') < 5 && got.finality.every((x) => x !== 'PROVISIONALLY_FINAL' && x !== 'FINAL'));
}, [0, 1, 2, 3, 4].slice(0, n));
scene('#7651, a roll half done, three old doors: a player who starts in time is DELIVERED by all', async (w) => {
  at(w, 1000); assert.deepEqual(await run(w), seven('receipt'));
  assert.deepEqual((await closed(w)).signed, seven('DELIVERED'));
}, [0, 1, 2]);
scene('#7651, a roll half done, three old doors: a player who never starts is FORFEIT by all seven', async (w) => {
  at(w, 18100); assert.ok(await until(() => count(outcomes(w), 'FORFEIT') === 7, 20000), JSON.stringify(outcomes(w)));
  assert.deepEqual((await closed(w)).signed, seven('FORFEIT'));
}, [0, 1, 2]);
