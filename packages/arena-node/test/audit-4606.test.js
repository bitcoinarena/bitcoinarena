// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4606 regression (wf20 c0-longrun-play-1) (long-running state): the #4275 fix notes every mark refused for lag on /play in lag_refused_marks, keyed by
// checkpoint id, with no per-entry bound and outside every prune (not a transcript table). A player whose run is behind the round clock signs
// any number of distinct marks (stateHash is free) and each one is a row kept for good. SAFE: the note is bounded per entry, as offered_marks is (#1548).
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


// a socket kept open: N frames, each answered before the next
const sayMany = (port, messages) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  const out = []; let i = 0;
  ws.on('open', () => ws.send(messages[i]));
  ws.on('message', (d, bin) => { out.push(bin ? 'receipt' : d.toString()); i++; if (i < messages.length) ws.send(messages[i]); else { ws.close(); resolve(out); } });
  ws.on('error', reject);
});

test('kanban #4606 (audit c0-longrun-play-1): one player\'s marks refused for lag on /play do not grow lag_refused_marks without bound (gap in #1548 through the #4275 note)', { timeout: 110000 }, async () => {
  const w = await setup();
  try {
    const d = w.b;
    await say(d.port, w.B1);
    assert.ok((await say(d.port, w.M1)) instanceof Uint8Array, 'M1 receipted');
    // the player's run falls behind the round clock (a paused tab, a long-lived socket): batches carry no lag rule
    skipBy(30000);
    assert.ok(typeof (await say(d.port, w.B2)) !== 'undefined');
    // N different marks, every one signed by the entry's own session key: tick 61..120 (after the head, within the inputs held),
    // the chain head as parent, and a stateHash the player picks - 2^256 of them. Each is refused for lag and noted for good.
    const m1 = decodeCheckpoint(splitSigned(w.M1).body);
    const N = 400;
    const frames = [];
    for (let i = 0; i < N; i++) {
      const sh = new Uint8Array(32); sh[0] = i & 0xff; sh[1] = i >> 8; sh[31] = 0x5a;
      frames.push(joinSigned(encodeCheckpoint({ roundId: w.rid, entryId: w.eid, tick: 61 + (i % 60), stateHash: sh, inputChainHash: m1.inputChainHash,
        previousHash: checkpointId(m1) }), ed25519.sign(checkpointId({ roundId: w.rid, entryId: w.eid, tick: 61 + (i % 60), stateHash: sh, inputChainHash: m1.inputChainHash, previousHash: checkpointId(m1) }), w.session)));
    }
    const answers = await sayMany(d.port, frames);
    const lagged = answers.filter((a) => /ticks behind (the round's|this seat's) clock/.test(a)).length;
    const rows = d.round.db.prepare('SELECT COUNT(*) n FROM lag_refused_marks').get().n;
    const offered = (() => { try { return d.round.db.prepare('SELECT COUNT(*) n FROM offered_marks').get().n; } catch (e) { return e.message; } })();
    console.log('  FACTS c0-longrun-play-1:', JSON.stringify({ sent: N, refusedForLag: lagged, lagRefusedRows: rows, offeredMarksRows: offered, sample: String(answers[0]).slice(0, 120) }));
    assert.equal(lagged, N, `setup: every mark is refused for lag (${answers[0]})`);
    assert.ok(rows <= 72, `one entry's ${N} self-signed late marks wrote ${rows} lag_refused_marks rows - never pruned, no per-entry cap (offered_marks is capped at 72, #1548/#3013)`);
  } finally { await w.close(); }
});
