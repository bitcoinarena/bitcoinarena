// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7641: AN END MARK A SEAT REFUSED FOR LAG WHILE THE ROUND WAS OPEN IS TAKEN AFTER THE CLOSE WHEN IT WAS IN TIME. One slow seat held a page's
// end mark up; the page offered it to the quick seats again past the limit, each refused it, remembered that (#4275) and never took it from the seat
// that held it: a won run signed as not delivered. What counts after the close is when the inputs came (#4570), or that f + 1 seats vouch for the mark.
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

async function setup(n = 7) {
  const mk = () => serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
  const seats = [];
  const close = async () => { await Promise.all(seats.map((d) => d.close().catch(() => { /* down */ }))); };
  // kanban #5164: a setup that throws closes the seats it started, or their servers hold the test file open forever
  try {
    for (let i = 0; i < n; i++) seats.push(await mk(i));
    for (const d of seats) { const there = seats.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`); d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const c = presentDay({ ...contractFor(seats.map((d) => d.round.pubkey), BigInt(WINDOW_MS), seats.map((d) => `http://127.0.0.1:${d.port}`)),
      gameId: COUNTER_GAME_ID, stakeMsat: 0n, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90,
      protocolVersion: 39, entryCloseMs: 60500n + 40000n }, testNow() + 45000);
    const rid = roundId(c);
    for (const d of seats) {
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
    for (const d of seats) assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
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



const own = (w, d) => d.round.results(w.rid, w.eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => decodePlayerResult(splitSignedResult(r.bytes).body).outcome)[0] || null;
const idOf = (m) => checkpointId(decodeCheckpoint(splitSigned(m).body));
const all = (w, f) => Promise.all(w.seats.map((d, i) => f(d, i)));
// the seat as it was before the cure: what it refused live is refused for good, and its own arrival of the inputs is all it asks
const asBefore = (d) => { d.round.lateAtClose = (id, c) => (d.round.lagRefused(id, c) ? 'refused here for lag' : d.round.inputsLagged(c.roundId, c.entryId, c.tick)); };

/** One run to its last tick: `holders` get the end mark in time, `lateInputs` get the tail's inputs only past the limit; the rest is offered the mark late. */
async function play(w, { holders = [], lateInputs = [], markOf = () => w.M2, before = [] }) {
  before.forEach((i) => asBefore(w.seats[i]));
  await all(w, async (d) => { await say(d.port, w.B1); assert.ok((await say(d.port, w.M1)) instanceof Uint8Array, 'the first mark is receipted'); });
  await all(w, async (d, i) => { if (!lateInputs.includes(i)) await say(d.port, w.B2); });
  for (const i of holders) assert.ok((await say(w.seats[i].port, markOf(i))) instanceof Uint8Array, `seat ${i} receipts the end mark`);
  skipBy(30000);
  await all(w, async (d, i) => {
    if (lateInputs.includes(i)) await say(d.port, w.B2);
    if (holders.includes(i)) return;
    assert.match(String(await say(d.port, markOf(i))), /ticks behind the round's clock/, `seat ${i} refuses it for lag`);
    assert.equal(d.round.lagRefused(idOf(markOf(i))), true, 'and remembers that');
  });
  await all(w, async (d) => assert.equal(await say(d.port, `close ${toHex(w.rid)}`), 'closed'));
  for (let t = Date.now(); Date.now() - t < 60000 && !w.seats.every((d) => own(w, d)); await wait(200));
  // each seat learns the others' results by its own watch
  for (let t = Date.now(); Date.now() - t < 20000 && !w.seats.every((d) => d.round.results(w.rid, w.eid).length === w.seats.length); await wait(200));
  const facts = { signed: w.seats.map((d) => own(w, d)), hold: w.seats.map((d) => d.round.holdsMark(idOf(w.M2))), finality: w.seats.map((d) => resultFinality(d.round, w.rid, w.eid).state), played: w.played };
  console.log('  FACTS #7641:', JSON.stringify(facts));
  return facts;
}
const same7 = (x) => Array(7).fill(x);
const scene = (name, f) => test(name, { timeout: 110000 }, async () => { const w = await setup(); try { await f(w); } finally { await w.close(); } });

scene('#7641: inputs in time everywhere, the end mark in time at one seat and refused late at six: every seat signs DELIVERED', async (w) => {
  const got = await play(w, { holders: [0] });
  assert.deepEqual(got.signed, same7('DELIVERED'));
});

scene('#7641: inputs late at four seats, three seats vouch for the mark: every seat signs DELIVERED', async (w) => {
  const got = await play(w, { holders: [0, 1, 2], lateInputs: [3, 4, 5, 6] });
  assert.deepEqual(got.signed, same7('DELIVERED'));
});

scene('#7641: inputs late at five seats, two seats vouch: two may be the player\'s own, nobody signs DELIVERED', async (w) => {
  const got = await play(w, { holders: [0, 1], lateInputs: [2, 3, 4, 5, 6] });
  assert.deepEqual(got.signed, same7('FAILED'));
  assert.deepEqual(got.hold.slice(2), Array(5).fill(false));
});

scene('#7641: a mark no seat received in time counts nowhere', async (w) => {
  const got = await play(w, {});
  assert.deepEqual(got.signed, same7('FAILED'));
  assert.deepEqual(got.hold, same7(false));
});

scene('#7641: two different end marks, each in time at one seat and refused late at the others: FORFEIT', async (w) => {
  const other = w.sign({ ...w.m2, stateHash: b32(0x77) });
  const got = await play(w, { holders: [0, 1], markOf: (i) => (i === 1 ? other : w.M2) });
  assert.deepEqual(got.signed, same7('FORFEIT'));
});

scene('#7641: a roll half done, two seats as before: five sign DELIVERED, and every seat agrees on one result', async (w) => {
  const got = await play(w, { holders: [0], before: [5, 6] });
  assert.deepEqual(got.signed.slice(0, 5), Array(5).fill('DELIVERED'));
  assert.equal(new Set(got.finality).size, 1, 'one state at every seat');
});

scene('#7641: a roll half done, three seats as before: the mark is not carried, all seven sign the same stopped run', async (w) => {
  const got = await play(w, { holders: [0], before: [4, 5, 6] });
  assert.deepEqual(got.signed, same7('FAILED'));
});
