// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4806: regression test from the 2.0 attack audit (wf20-c2-seat-play-1) - the skipped-unverified lines of carryReceipts are not doubt.
// kanban #1489 run #4535, angle ONE MALICIOUS SEAT OPERATOR (c2-seat-play-1). REGRESSION / GAP IN #2661 (and #2551).
//
// #2661 (done) ruled: what shows no start - junk bytes, a bad signature, OFF-COMMITTEE SIGNERS, RECEIPTS OF ANOTHER ENTRY'S
// MARKS - goes to report.ignored, never report.refused, because #neverStarted reads every refused line as doubt that the
// player started. On 2.0 verify.js carryReceipts skips an off-committee signer before any curve work (#2151) and then
// pushes "N receipts from signers off this round's committee, skipped unverified" (and the same for other-entry receipts)
// into report.refused. One seated operator that appends ONE receipt under a throwaway key (never verified) to its
// GET /receipts answer keeps every honest seat of the round from signing a walk-away FORFEIT.
// SAFE: a walk-away (no first mark anywhere) is FORFEIT at the honest seat whatever off-committee receipts a peer appends.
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
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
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
    return { a, b, c, rid, eid, close };
  } catch (e) { await close(); throw e; }
}

/** The malicious seat in front of B: all B says, its GET /receipts with one throwaway-key receipt appended. */
async function lyingFront(bPort) {
  const stranger = schnorr.utils.randomSecretKey();
  const r = { checkpointId: rand(32), receivedAtMs: 1n, nodePubkey: schnorr.getPublicKey(stranger) };
  const extra = Buffer.from(joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), stranger)));
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const x of req) chunks.push(x);
    try {
      const up = await fetch(`http://127.0.0.1:${bPort}${req.url}`, { method: req.method,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      let body = Buffer.from(await up.arrayBuffer());
      const rec = req.url.startsWith('/receipts');
      if (rec) body = Buffer.concat([up.ok ? body : Buffer.alloc(0), extra]);
      res.writeHead(rec ? 200 : up.status, { 'content-type': up.headers.get('content-type') || 'application/octet-stream' });
      res.end(body);
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

const look = (w, d) => ({
  results: [...new Set(d.round.results(w.rid, w.eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))],
  finality: resultFinality(d.round, w.rid, w.eid).state });

test('kanban #4806: one seat appending a throwaway-key receipt to GET /receipts keeps no walk-away from FORFEIT at an honest seat (#2661)', { timeout: 110000 }, async () => {
  const w = await setup();
  const front = await lyingFront(w.b.port);
  try {
    // the player joined and never sent a first mark. Honest seat A asks seat B only through B's lying front.
    w.a.verifier.peers = [front.url];
    skipBy(20000);
    for (const d of [w.b, w.a]) assert.equal(await say(d.port, `close ${toHex(w.rid)}`), 'closed');
    for (let t = Date.now(); Date.now() - t < 20000; await wait(250)) if (w.a.round.results(w.rid, w.eid).length && w.b.round.results(w.rid, w.eid).length) break;
    await wait(1000);
    const carried = w.a.verifier.carried.get(`${toHex(w.rid)}:${toHex(w.eid)}`);
    const facts = { a: look(w, w.a), b: look(w, w.b), refusedAtA: carried && carried.refused, ignoredAtA: carried && carried.ignored };
    console.log('  FACTS c2-seat-play-1:', JSON.stringify(facts));
    assert.ok(facts.b.results.includes('FORFEIT/0'), `control: the seat whose peer is honest signs the walk-away FORFEIT: ${JSON.stringify(facts)}`);
    assert.deepEqual(facts.refusedAtA, [], `kanban #4806: a record skipped unverified is no doubt: ${JSON.stringify(facts)}`);
    assert.ok(facts.ignoredAtA.some((l) => /off this round's committee, skipped unverified/.test(l)), `kanban #4806: the skip is still named: ${JSON.stringify(facts)}`);
    assert.ok(facts.a.results.includes('FORFEIT/0'), `the honest seat A signed no FORFEIT for a player who never started - one throwaway-key receipt from one seat read as doubt: ${JSON.stringify(facts)}`);
  } finally { front.close(); await w.close(); }
});
