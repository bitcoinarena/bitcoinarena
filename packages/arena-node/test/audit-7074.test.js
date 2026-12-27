// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7074: THE MARK A CLOSE IS HELD FOR IS THE NEXT ONE OF THIS SEAT'S OWN CHAIN. A page that missed the answers to a mark signs one more on
// the head before it; every seat refuses that and the page goes on from the head it reads back. Such a mark, listed by a peer, is not the run's
// final mark: the close is not held for it, and the honest DELIVERED run is signed as what it is. A close whose carried transcript is the
// whole run signs the replay's own answer on every path. Control beside it: the same run with nothing listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { ed25519 } from '@noble/curves/ed25519.js';
import { testNow } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { assumeAssigned } from './assignment.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from './cores/counter.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { schnorr } from '../src/schnorr.js';
import { resultFinality } from '../src/finality.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { judgeProof, coreForRound } from '../src/arbiter.js';
import { encodeSlashProof, joinSlashEvidence } from '../../arena-protocol/src/slash.js';
import { encodeRoundContract, decodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { decodePlayerResult, splitSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { OBJECTION_WINDOW_MS } from '../../arena-protocol/src/window.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => new Uint8Array(randomBytes(n));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const RANDOMNESS = b32(0x9b);
const [LOW] = CONFIGS;
const WORDS = [65536, 0, 0, 0, 0];
const beaconFor = (q) => ({ hash: RANDOMNESS, height: 900001,
  timeMs: q && q.contract && typeof q.contract.committeeTimeMs === 'bigint' ? q.contract.committeeTimeMs + 400n : 900n });
const contractFor = (nodes) => {
  const c = { startDeadlineTicks: 90, networkId: NETWORK_ID_REGTEST, censusConfirmations: 1, gameVerifySlots: nodes.length, settlementSlots: nodes.length,
    startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: OBJECTION_WINDOW_MS, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
    stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', bondMinSats: 50000n, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
    federationId: TEST_FEDERATION_ID };
  Object.assign(c, { gameId: COUNTER_GAME_ID, stakeMsat: 0n, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
    blockTicks: LOW.config.ticks });
  const shift = BigInt(testNow() + 3000) - roundEndMs(c);
  return { ...c, committeeTimeMs: c.committeeTimeMs + shift, startTimeMs: c.startTimeMs + shift, entryCloseMs: c.entryCloseMs + shift };
};
const say = (port, message) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  ws.on('open', () => ws.send(message));
  ws.on('message', (d, bin) => { resolve(bin ? new Uint8Array(d) : d.toString()); ws.close(); });
  ws.on('error', reject);
});
const own = (d, rid, eid) => d.round.results(rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; });

/** One honest run at three seats (two of three agree); `attack` true: seat `bad` lists the refused stale mark and its receipt over it. */
async function play(attack, objectToo = false) {
  const seats = [];
  let front = null;
  try {
    for (let i = 0; i < 3; i++)
      seats.push(await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, funded: () => true, randomnessFor: beaconFor,
        windowChain: CLOCK.chainView(), roundClock: testNow, finality: { everyMs: 100 } }));
    const [a, c, bad] = seats;
    let extraMark = null; let extraReceipt = null;
    front = createServer(async (req, res) => {
      try {
        const chunks = []; for await (const x of req) chunks.push(x);
        const r = await fetch(`http://127.0.0.1:${bad.port}${req.url}`, { method: req.method, body: chunks.length ? Buffer.concat(chunks) : undefined });
        let body = Buffer.from(await r.arrayBuffer());
        if (attack && r.status === 200 && extraMark && req.url.startsWith('/checkpoints')) body = Buffer.concat([body, extraMark]);
        if (attack && r.status === 200 && extraReceipt && req.url.startsWith('/receipts')) body = Buffer.concat([body, extraReceipt]);
        const headers = { 'content-type': r.headers.get('content-type') || 'application/octet-stream' };
        if (r.headers.get('x-no-quorum')) headers['x-no-quorum'] = r.headers.get('x-no-quorum');
        res.writeHead(r.status, headers); res.end(r.status === 204 ? undefined : body);
      } catch (e) { res.writeHead(502); res.end(String(e.message)); }
    });
    await new Promise((r) => front.listen(0, '127.0.0.1', r));
    const at = (d) => (d === bad ? `http://127.0.0.1:${front.address().port}` : `http://127.0.0.1:${d.port}`);
    for (const d of seats) { const there = seats.filter((x) => x !== d).map(at); d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }

    const contract = contractFor(seats.map((d) => d.round.pubkey));
    const rid = roundId(contract);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, rid, contract.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: b32(0x0a), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n,
      donationMsat: 0n, joinTick: 0, worldSecret: fromHex(`01${'00'.repeat(30)}6d`), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33),
      feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
      assert.equal(r.status, 201, await r.text());
    }

    // the run: four batches of 30 ticks, a mark after each
    const st = COUNTER.adapter.start(seedWordForEntry(entry, RANDOMNESS), LOW.config);
    const batches = []; const hashes = [];
    for (let k = 0; k < 4; k++) {
      for (let t = 0; t < 30; t++) COUNTER.adapter.step(st, WORDS);
      hashes.push(fromHex(COUNTER.adapter.stateHash(st)));
      batches.push({ roundId: rid, entryId: eid, previousHash: k ? batchId(batches[k - 1]) : GENESIS, firstTick: 30 * k,
        ticks: Array.from({ length: 30 }, () => [...WORDS]), liquidations: [] });
    }
    const mark = (k, previousHash) => ({ roundId: rid, entryId: eid, tick: 30 * (k + 1), stateHash: hashes[k], inputChainHash: batchId(batches[k]),
      previousHash, sessionPubkey: entry.sessionPubkey });
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const sendBatch = async (k) => { for (const d of seats) await say(d.port, signedBatchOf(batches[k], (id) => ed25519.sign(id, session))); };
    const sendMark = async (m) => { const out = []; for (const d of seats) out.push(await say(d.port, sign(m))); return out; };
    const m1 = mark(0, NO_PREVIOUS);
    const m2 = mark(1, checkpointId(m1));
    const stale = mark(2, checkpointId(m1));      // the page missed m2's answers: one mark on the old head
    const m3 = mark(3, checkpointId(m2));         // the head read back: the run goes on and ends
    await sendBatch(0);
    for (const x of await sendMark(m1)) assert.equal(typeof x, 'object', `first mark: ${x}`);
    await sendBatch(1);
    for (const x of await sendMark(m2)) assert.equal(typeof x, 'object', `second mark: ${x}`);
    await sendBatch(2);
    for (const x of await sendMark(stale)) assert.match(String(x), /does not follow the chain head/, 'the stale mark is refused at every seat');
    await sendBatch(3);
    for (const x of await sendMark(m3)) assert.equal(typeof x, 'object', `final mark: ${x}`);
    for (const d of [a, c]) assert.ok(d.round.refusedOfferedMark(checkpointId(stale)), 'an honest seat remembers that it refused the stale mark');

    // one peer lists the refused mark and a receipt of its own over it
    extraMark = Buffer.from(sign(stale));
    const rec = { checkpointId: checkpointId(stale), receivedAtMs: BigInt(testNow()), nodePubkey: bad.round.pubkey };
    extraReceipt = Buffer.from(joinSignedReceipt(encodeCheckpointReceipt(rec), schnorr.sign(receiptId(rec), bad.round.identity.secret)));

    for (const d of [a, c]) assert.equal(await say(d.port, `close ${toHex(rid)}`), 'closed');
    for (const stop = Date.now() + 40000; Date.now() < stop && !(own(a, rid, eid).length && own(c, rid, eid).length); await wait(200));
    const facts = { attack, played: COUNTER.adapter.result(st), a: own(a, rid, eid), c: own(c, rid, eid),
      marksAtA: a.round.checkpoints(rid, eid).count, forkAtA: a.round.provenFork(rid, eid) };
    console.log('  FACTS (7074):', JSON.stringify(facts));
    if (!attack || !objectToo) return facts;
    // THE SECOND HALF: anyone objects to the FAILED run with the PUBLIC evidence of honest seat A (its /canonical and /receipts, nothing made up),
    // and the arbitration set judges honest seat A's own signed result on it
    for (const stop = Date.now() + 10000; Date.now() < stop && !resultFinality(a.round, rid, eid).runId; await wait(100));
    const signedRunId = resultFinality(a.round, rid, eid).runId;
    assert.ok(signedRunId, 'the honest seats agreed on one run');
    const signedResult = new Uint8Array(a.round.results(rid, eid).find((r) => toHex(r.nodePubkey) === toHex(a.round.pubkey)).bytes);
    const stored = decodeRoundContract(encodeRoundContract(contract));
    const built = await buildObjectionBundle({ base: `http://127.0.0.1:${a.port}`, roundId: rid, entryId: eid, signedRunId, playerPubkey: entry.playerPubkey,
      claimed: { outcome: facts.played.outcome, score: facts.played.score }, protocolVersion: stored.protocolVersion });
    const bondOutpoint = { txid: b32(0x71), vout: 0 };
    const body = decodePlayerResult(splitSignedResult(signedResult).body);
    const evidence = joinSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: entry.playerPubkey, nodePubkey: a.round.pubkey, transcriptHash: built.transcriptHash,
      signedResultId: resultId(body), bondTxid: bondOutpoint.txid, bondVout: bondOutpoint.vout }), signedResult);
    const judged = await judgeProof({ evidence, bundle: built.bundle, entry, entryId: eid, contract: stored, committee: stored.nodes,
      advert: { nodePubkey: a.round.pubkey }, bondOutpoint, core: coreForRound(stored, rid, [COUNTER_GAME]), roundRandomness: RANDOMNESS });
    const door = await fetch(`http://127.0.0.1:${c.port}/objection?round=${toHex(rid)}&entry=${toHex(eid)}`, { method: 'POST', body: built.bundle });
    facts.door = `${door.status} ${(await door.text()).slice(0, 160)}`;
    facts.judged = { slashed: judged.slashed, offence: judged.offence, why: judged.why, signed: judged.signed, replayed: judged.replayed };
    console.log('  FACTS (7074, objection):', JSON.stringify(facts));
    return facts;
  } finally {
    if (front) { front.closeAllConnections(); front.close(); }
    for (const d of seats) { try { await Promise.race([d.close(), wait(5000)]); } catch { /* down */ } }
  }
}

test('#7074: one seat listing a stale mark every seat refused does not turn a DELIVERED run into FAILED', { timeout: 150000 }, async () => {
  const control = await play(false);
  assert.match(String(control.a), /^DELIVERED\//, `control (no attack), seat A: ${JSON.stringify(control)}`);
  assert.match(String(control.c), /^DELIVERED\//, `control (no attack), seat C: ${JSON.stringify(control)}`);
  const hit = await play(true);
  assert.equal(hit.a.length, 1, `honest seat A signed one result: ${JSON.stringify(hit)}`);
  assert.equal(hit.c.length, 1, `honest seat C signed one result: ${JSON.stringify(hit)}`);
  assert.deepEqual([hit.a[0], hit.c[0]], [control.a[0], control.c[0]],
    `one seat's listing of a mark every honest seat had refused changed the signed result of an honest DELIVERED run: ${JSON.stringify(hit)}`);
});

test('#7074: the honest seats that signed after one seat listed a refused stale mark are not slashable for it', { timeout: 100000 }, async () => {
  const hit = await play(true, true);
  assert.equal(hit.judged.slashed, false,
    `the arbiter slashes honest seat A for the result the one seat's listing made it sign: ${JSON.stringify(hit)}`);
});
