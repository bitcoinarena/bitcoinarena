// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4882 (wf20 e0-longrun-play-1): A RESTART FORGETS THAT THE DECIDED LATE START WAS ALREADY FORWARDED (gap in #2267/#2357/#2387).
// The replay guard for the public late first mark (GET /start-forfeit) reads `firstMarkForwards` and the #2387 re-offer clock - both kept
// in memory only. After a seat restart (update, crash, reboot after days of uptime) the record is gone: replayOfDecided is false and every
// stranger frame of that public mark runs a full forwardFirstMark - one POST /first-mark to EVERY peer per frame - until one of those
// forwards has awaited all its peers (3 s per slow peer, sequential). SAFE: after a restart, N replays of the decided late start reach a
// peer at most once.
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

const slowSpy = (delayMs) => new Promise((resolve) => {
  const hits = { firstMark: 0 };
  const srv = createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    if (path === '/first-mark') hits.firstMark++;
    req.resume();
    req.on('end', () => setTimeout(() => { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ forfeit: true, why: 'FORFEIT: late' })); }, delayMs));
  });
  srv.listen(0, '127.0.0.1', () => resolve({ hits, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(r); }) }));
});

test('e0-longrun-play-1: after a seat restart, replays of the public decided late first mark reach a peer at most once', { timeout: 110000 }, async () => {
  const dbA = openStore(':memory:');
  const mk = (db, port = 0) => serve(db, { plugins: [COUNTER_GAME], port, ...opts, finality: { everyMs: 100 } });
  let a = await mk(dbA); const b = await mk(openStore(':memory:'));
  const aPort = a.port;
  const wire = () => { for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; } };
  wire();
  const spy = await slowSpy(1500);
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      gameId: COUNTER_GAME_ID, stakeMsat: 0n, federationId: new Uint8Array(32), simCoreHash: fromHex(COUNTER.hash), configHash: LOW.hash,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90 }, testNow() + 20000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, rid, c.nodes);
    }
    skipBy(Number(c.committeeTimeMs) - testNow() + 300);   // to the committee: entries open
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
    const words = (from) => Array.from({ length: 60 }, (_, t) => wordsAt(from + t));
    for (let t = 0; t < 120; t++) ad.step(st, wordsAt(t));
    const b1 = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words(0), liquidations: [] };
    const b2 = { roundId: rid, entryId: eid, previousHash: batchId(b1), firstTick: 60, ticks: words(60), liquidations: [] };
    // THE PLAYER'S FIRST MARK AT TICK 120, past the start line (90): a late start, decided FORFEIT
    const m = { roundId: rid, entryId: eid, tick: 120, stateHash: fromHex(ad.stateHash(st)), inputChainHash: batchId(b2), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    const M = joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const sb = (x) => signedBatchOf(x, (id) => ed25519.sign(id, session));
    const answers = [];
    for (const f of [sb(b1), sb(b2), M]) answers.push(String(await say(a.port, f)).slice(0, 90));
    let sf = {};
    for (let i = 0; i < 60; i++) {
      sf = await (await fetch(`http://127.0.0.1:${a.port}/start-forfeit?entry=${toHex(eid)}`)).json().catch(() => ({}));
      if (sf.forwarded && sf.mark) break;
      await wait(100);
    }
    console.log('  SETUP:', JSON.stringify({ answers, startForfeit: !!a.round.startForfeit(eid), forwarded: sf.forwarded }));
    assert.ok(a.round.startForfeit(eid), 'setup: A recorded no late start');
    const pub = fromHex(sf.mark);

    // CONTROL, before the restart: the same peer, N concurrent replays
    a.verifier.peers = [spy.url];
    const N = 20;
    await Promise.all(Array.from({ length: N }, () => say(a.port, pub).catch(() => null)));
    await wait(2500);
    const beforeRestart = spy.hits.firstMark;

    // THE SEAT RESTARTS on its own store (days of uptime end in an update or reboot)
    await a.close();
    a = await mk(dbA, aPort);
    wire();
    a.verifier.peers = [spy.url];
    const kept = !!a.round.startForfeit(eid);
    const hitsAtRestart = spy.hits.firstMark;
    await Promise.all(Array.from({ length: N }, () => say(a.port, pub).catch(() => null)));
    await wait(2500);
    const afterRestart = spy.hits.firstMark - hitsAtRestart;
    const facts = { frames: N, postsBeforeRestart: beforeRestart, startForfeitKeptOverRestart: kept, postsAfterRestart: afterRestart };
    console.log('  FACTS e0-longrun-play-1:', JSON.stringify(facts));
    assert.ok(afterRestart <= 1,
      `after a restart, ${N} stranger replays of the decided late first mark made the seat POST /first-mark to one peer ${afterRestart} times (before the restart: ${beforeRestart}): ${JSON.stringify(facts)}`);
  } finally {
    await spy.close();
    try { await a.close(); } catch { /* down */ } try { await b.close(); } catch { /* down */ }
  }
});
