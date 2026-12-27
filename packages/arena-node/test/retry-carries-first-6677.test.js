// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// n00-race-play-1: A RECEIPT HANDED TO A SEAT RIGHT AFTER ITS CLOSE makes it sign before the close has pulled the peers' receipts.
// server.js runs verifier.retry() for every new receipt of a CLOSED round. retry() replays and signs WITHOUT carryReceipts, and while the
// close's own carryReceipts is still waiting on a slow peer nothing is in `carried`, so no "waiting on" rule holds it. The seat then holds a
// full set of receipts only for the first mark (the first-mark forward exchanges them) and for the mark the stranger completed: the canonical
// transcript is the first mark alone. A first mark at the join tick names GENESIS, so an honest DELIVERED run is signed FORFEIT 0, for good.
// SAFE: the seat signs the same result with and without that public receipt.
import { createServer } from 'node:http';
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

// ONE SLOW PEER OF THE ROUND: its GET /receipts answers (empty) after delayMs, every other door 404 at once
const slowPeer = (delayMs) => new Promise((resolve) => {
  const srv = createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    req.resume();
    if (path === '/receipts') setTimeout(() => { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(); }, delayMs);
    else { res.writeHead(404); res.end(); }
  });
  srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) }));
});

async function run(stranger) {
  const mk = () => serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
  const a = await mk(), b = await mk(), slow = await slowPeer(4000);
  const at = (d) => `http://127.0.0.1:${d.port}`;
  const wire = (extra) => { for (const [d, o] of [[a, b], [b, a]]) { d.verifier.peers = [...extra, at(o)]; d.stakeSecrets.peers = [at(o)]; d.dkg.peers = [at(o)]; } };
  wire([]);
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map(at)),
      protocolVersion: 34, gameId: COUNTER_GAME_ID, stakeMsat: 0n, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90 }, testNow() + 5000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      const r = await fetch(`${at(d)}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, rid, c.nodes);
    }
    skipBy(Number(c.committeeTimeMs) - testNow() + 300);
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of [a, b]) { const r = await fetch(`${at(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); }
    // AN HONEST RUN: a first mark at the join tick (no batch yet: GENESIS, client.js #inputHeadThrough), one at 60, the final one at 120
    const ad = COUNTER.adapter, st = ad.start(seedWordForEntry(entry, RANDOMNESS), LOW.config);
    const sb = (x) => signedBatchOf(x, (id) => ed25519.sign(id, session));
    const markAt = (tick, inputChainHash, previousHash) => {
      const m = { roundId: rid, entryId: eid, tick, stateHash: fromHex(ad.stateHash(st)), inputChainHash, previousHash, sessionPubkey: entry.sessionPubkey };
      return { id: checkpointId(m), bytes: joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session)) };
    };
    const words = (from) => Array.from({ length: 60 }, (_, t) => wordsAt(from + t));
    const m0 = markAt(0, GENESIS_HASH, NO_PREVIOUS);
    const b1 = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words(0), liquidations: [] };
    for (let t = 0; t < 60; t++) ad.step(st, wordsAt(t));
    const m1 = markAt(60, batchId(b1), m0.id);
    const b2 = { roundId: rid, entryId: eid, previousHash: batchId(b1), firstTick: 60, ticks: words(60), liquidations: [] };
    for (let t = 60; t < 120; t++) ad.step(st, wordsAt(t));
    const m2 = markAt(120, batchId(b2), m1.id);
    for (const d of [a, b]) assert.ok((await say(d.port, m0.bytes)) instanceof Uint8Array, 'setup: the first mark receipted');
    for (let i = 0; i < 50 && ![a, b].every((d) => d.round.receiptCount(m0.id) >= 2); i++) await wait(100);
    assert.deepEqual([a, b].map((d) => d.round.receiptCount(m0.id)), [2, 2], 'setup: the first mark carried by both seats');
    const finals = [];   // each seat's public receipt of the final mark (its answer on /play, and at GET /receipts)
    for (const d of [a, b]) {
      assert.equal(await say(d.port, sb(b1)), '60'); assert.ok((await say(d.port, m1.bytes)) instanceof Uint8Array, 'setup: the mark at 60');
      assert.equal(await say(d.port, sb(b2)), '60'); const r = await say(d.port, m2.bytes); assert.ok(r instanceof Uint8Array, `setup: the final mark: ${r}`); finals.push(r);
    }
    await wait(300);
    const before = [a, b].map((d) => [m0, m1, m2].map((m) => d.round.receiptCount(m.id)));
    wire([slow.url]);
    await Promise.all([a, b].map((d) => say(d.port, `close ${toHex(rid)}`)));
    if (stranger) { await say(a.port, finals[1]); await say(b.port, finals[0]); }
    const own = (d) => { const r = d.round.results(rid, eid).find((x) => toHex(x.nodePubkey) === toHex(d.round.pubkey));
      if (!r) return null; const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; };
    for (let t = Date.now(); Date.now() - t < 25000 && !(own(a) && own(b)); await wait(100));
    await wait(6000);   // the close's own pull ends too: what is signed stays
    const out = { stranger, receiptsAtClose: before, receiptsAfter: [a, b].map((d) => [m0, m1, m2].map((m) => d.round.receiptCount(m.id))), a: own(a), b: own(b) };
    console.log('  FACTS n00-race-play-1:', JSON.stringify(out));
    return out;
  } finally { await slow.close(); for (const d of [a, b]) try { await d.close(); } catch { /* down */ } }
}

test('n00-race-play-1: a public receipt handed in right after the close does not change what the seats sign for an honest winner', { timeout: 150000 }, async () => {
  const quiet = await run(false);
  assert.match(String(quiet.a), /^DELIVERED\//, 'control: seat A signs the run DELIVERED');
  assert.equal(quiet.b, quiet.a, 'control: seat B signs the same');
  const attacked = await run(true);
  assert.deepEqual([attacked.a, attacked.b], [quiet.a, quiet.b],
    `one public receipt per seat, sent by a stranger right after the close, changed the signed result of an honest run: ${JSON.stringify(attacked)}`);
});
