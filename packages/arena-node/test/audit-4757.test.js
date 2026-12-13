// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4757 (audit wf20 c1-outsider-play-2, gap in #2411): #2411 ruled that a first-mark refusal the PLAYER caused (its inputs never reached the seat, "names
// inputs this node has not seen", "does not follow the chain head") is no refusal by an up seat - never kept (putRefusedFirstMark), never
// counted (verify.js reads a peer's /refused-first-mark through playerCausedRefusal). But the seat that HOLDS the first mark counts its
// FORWARD's answers (first_mark_offers) in #noQuorum's held branch, and forwardFirstMark records every non-receipt answer as 'refused',
// whatever the peer said. A player who first hands the other seat one empty signed batch of his own (a fork of his own input chain, which a
// run may carry before its first tick) makes that seat refuse the forward "names inputs this node has not seen" - recorded 'refused' at the
// holding seat, which then decides the entry §13C VOID (a refund) once the result window ends: a refusal the player chose turned into the
// operator side's fault. The choice comes after the start was played: batches carry no lag rule and the first mark may wait for the start
// line (900 ticks live), so a player who sent his inputs to some seats only takes the refund on a bad start and plays on after a good one.
// SAFE: a forward the peer refused for the player's own reason does not make the entry VOID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { testNow, skipTo, decidesFromMs } from './test-clock.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from './cores/counter.js';
import { assumeAssigned } from './assignment.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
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

const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => new Uint8Array(randomBytes(n));
const RANDOMNESS = b32(0x9b);
const BEACON = { hash: RANDOMNESS, height: 900001, timeMs: 900n };
const GENESIS_HASH = (await import('../../arena-protocol/src/transcript.js')).GENESIS;
const WINDOW_MS = 3000;
const WINNER = { key: b32(0x0a), worldSecret: fromHex(`01${'00'.repeat(30)}6d`) };
const wordsAt = () => [65536, 0, 0, 0, 0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function presentDay(contract, endMs) {
  const shift = BigInt(endMs) - roundEndMs(contract);
  return { ...contract, committeeTimeMs: contract.committeeTimeMs + shift, startTimeMs: contract.startTimeMs + shift, entryCloseMs: contract.entryCloseMs + shift };
}
const contractFor = (nodes, publicationRelays = []) => ({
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

const look = (rid, eid, d) => ({
  results: [...new Set(d.round.results(rid, eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))],
  noQuorum: d.round.noQuorum(eid) ? `${d.round.noQuorum(eid).outcome}: ${String(d.round.noQuorum(eid).why).slice(0, 140)}` : null,
  finality: resultFinality(d.round, rid, eid).state });

test('kanban #4757: a forward the peer refused for the player\'s own forked inputs does not make the entry §13C VOID', { timeout: 115000 }, async () => {
  const mk = () => serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
  const a = await mk(); const b = await mk();
  try {
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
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
    const sb = (x) => signedBatchOf(x, (id) => ed25519.sign(id, session));
    const words = (from) => Array.from({ length: 60 }, (_, t) => wordsAt(from + t));
    for (let t = 0; t < 60; t++) ad.step(st, wordsAt(t));
    const b1 = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words(0), liquidations: [] };
    const m1 = { roundId: rid, entryId: eid, tick: 60, stateHash: hashNow(), inputChainHash: batchId(b1), previousHash: NO_PREVIOUS };
    for (let t = 60; t < 120; t++) ad.step(st, wordsAt(t));
    const b2 = { roundId: rid, entryId: eid, previousHash: batchId(b1), firstTick: 60, ticks: words(60), liquidations: [] };
    const m2 = { roundId: rid, entryId: eid, tick: 120, stateHash: hashNow(), inputChainHash: batchId(b2), previousHash: checkpointId(m1) };

    // THE PLAYER PLAYS THE START OF HIS RUN (batches carry no lag rule and no mark is due before the start line) at A only...
    assert.equal(await say(a.port, sb(b1)), '60');
    // ...SEES IT, and only then chooses the refund: he forks his own inputs at B - one empty signed batch from genesis (a run may carry
    // such batches before its first tick) - and sends his first mark to A, which receipts it and forwards it to B; B refuses (its chain is the fork)
    const fork = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: [], liquidations: [] };
    assert.equal(await say(b.port, sb(fork)), '0', 'setup: B took the player\'s own empty batch');
    assert.ok((await say(a.port, sign(m1))) instanceof Uint8Array, 'A receipted the first mark');
    assert.equal(await say(a.port, sb(b2)), '60');
    assert.ok((await say(a.port, sign(m2))) instanceof Uint8Array, 'A receipted the last mark');
    for (let i = 0; i < 40 && !Object.keys(a.round.firstMarkOffers(eid)).length; i++) await wait(100);
    const offers = a.round.firstMarkOffers(eid);
    const bRefusedHere = b.round.refusedFirstMark(eid);
    for (const d of [a, b]) assert.equal(await say(d.port, `close ${toHex(rid)}`), 'closed');
    await wait(1500);
    const atClose = { a: look(rid, eid, a), b: look(rid, eid, b) };
    // PAST THE RESULT WINDOW: §13C decides
    skipTo(await decidesFromMs(c) + 2000);
    for (let t = Date.now(); Date.now() - t < 40000; await wait(250)) if (a.round.noQuorum(eid) || a.round.results(rid, eid).length) break;
    await wait(1500);
    const facts = { offers, bKeptARefusal: !!bRefusedHere, atClose, after: { a: look(rid, eid, a), b: look(rid, eid, b) } };
    console.log('  FACTS kanban #4757:', JSON.stringify(facts));
    assert.ok(Object.values(offers).length === 1 && Object.values(offers)[0] !== 'receipted', 'setup: B did not receipt A\'s forward');
    assert.equal(bRefusedHere, null, 'setup: B itself kept no refusal (#2411: the player caused it)');
    const nq = a.round.noQuorum(eid);
    assert.ok(!(nq && nq.outcome === 'VOID'),
      `A decided the entry §13C VOID (a refund) on B's refusal of its forward - a refusal the player caused by forking his own inputs at B: ${JSON.stringify(facts)}`);
    assert.equal(Object.values(offers)[0], 'player-refused', 'A recorded B\'s refusal as the player\'s own doing, not an up seat\'s');
  } finally { try { await a.close(); } catch { /* down */ } try { await b.close(); } catch { /* down */ } }
});
