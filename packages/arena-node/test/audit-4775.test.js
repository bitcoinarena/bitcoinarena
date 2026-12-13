// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// wf20 c1-outsider-play-1 (gap in #2387 / #2750 / #3314): the /play door throttles a replay of the held first mark only when the frame's
// bytes equal the stored mark (replayOfHeld). Ed25519 lets the player sign one mark any number of times (a fresh nonce each time, every
// signature valid under STRICT - kanban #4321 says as much). A re-signed copy of the held first mark is therefore "no replay": it verifies
// (signedFirst), is not the stored bytes, and runs forwardFirstMark with no `only` and no reofferDue clock - every peer that has not
// receipted the mark gets POST /first-mark carrying the WHOLE input chain through the first mark, per frame, unawaited.
// A free entry's player sends one 160-byte frame per copy; the seat rebuilds and posts the chain each time.
// Safe: re-signed copies of the held first mark are throttled like byte-identical replays (at most one re-offer per peer per clock).
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { COUNTER, COUNTER_HASH } from './cores/counter.js';
import { testGame } from './plugins/sign.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { sha512 } from '@noble/hashes/sha2.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { assumeStakeSeen } from './assignment.js';

const BLOCK_TICKS = 10800;
const LONG_CONFIG = { target: 1000, ticks: BLOCK_TICKS };
const LONG_CONFIG_HASH = createHash('sha256').update(`counter-config:${LONG_CONFIG.target}:${LONG_CONFIG.ticks}`).digest();
const LONG_CORE = Object.freeze({ ...COUNTER, configs: new Map([[LONG_CONFIG_HASH.toString('hex'), LONG_CONFIG]]) });
const LONG_GAME = testGame({ name: 'long-counter', cores: new Map([[COUNTER_HASH, LONG_CORE]]), runTicksMax: BLOCK_TICKS });
const HOSTED = [LONG_GAME];
const b32 = (n) => new Uint8Array(32).fill(n);
const START_MS = 60500;
const contract = () => ({
  networkId: b32(0x4e), configHash: new Uint8Array(LONG_CONFIG_HASH), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: LONG_GAME.gameId, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'), startTimeMs: BigInt(START_MS), entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
});
const entryFor = (rid, sessionPubkey) => ({
  roundId: rid, playerPubkey: b32(6), sessionPubkey,
  stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});
const post = async (port, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body });
  return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
};
const say = (port, message) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/play`);
  ws.on('open', () => ws.send(message));
  ws.on('message', (d, bin) => { resolve(bin ? new Uint8Array(d) : d.toString()); ws.close(); });
  ws.on('error', reject);
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const le = (b) => { let x = 0n; for (let i = b.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[i]); return x; };
const le32 = (x) => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
// AN ED25519 SIGNATURE WITH A NONCE OF THE SIGNER'S CHOICE: R = rB, S = r + H(R || A || M) a mod L - as valid as the deterministic one
function signWithNonce(secret, msg) {
  const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(secret);
  const r = (le(crypto.getRandomValues(new Uint8Array(64))) % (L - 1n)) + 1n;
  const R = ed25519.Point.BASE.multiply(r).toBytes();
  const k = le(sha512(new Uint8Array([...R, ...pointBytes, ...msg]))) % L;
  const S = (r + k * scalar) % L;
  return new Uint8Array([...R, ...le32(S)]);
}

const spyServer = () => new Promise((resolve) => {
  const hits = { firstMark: 0, bytes: 0 };
  const srv = createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    if (path === '/first-mark') hits.firstMark++;
    req.on('data', (d) => { if (path === '/first-mark') hits.bytes += d.length; });
    req.on('end', () => { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ why: 'busy' })); });
  });
  srv.listen(0, '127.0.0.1', () => resolve({ hits, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) }));
});

test('audit-4775 (wf20-c1-outsider-play-1): re-signed copies of the held first mark on /play are throttled like byte-identical replays', { timeout: 120000 }, async () => {
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => START_MS + 1000 });
  const spy = await spyServer();
  try {
    const session = ed25519.utils.randomSecretKey();
    const rid = (await post(node.port, '/round', encodeRoundContract(contract()))).bytes;
    assert.equal(rid.length, 32, 'setup: the round');
    const e = entryFor(rid, ed25519.getPublicKey(session));
    const eid = (await post(node.port, '/entry', encodeEntryContract(e))).bytes;
    assert.equal(eid.length, 32, 'setup: the attacker\'s own free entry joined');
    assumeStakeSeen(node.round, e);
    // the player's batches before its first mark, one tick each, over /play (signed by its session key)
    const FIRST_AT = 60;
    let prev = GENESIS;
    for (let t = 0; t < FIRST_AT; t++) {
      const bt = { roundId: rid, entryId: eid, previousHash: prev, firstTick: t, ticks: [[1, t, 0, 0, 0]], liquidations: [], loads: [] };
      const got = await say(node.port, signedBatchOf(bt, (id) => ed25519.sign(id, session)));
      assert.equal(got, '1', `setup: batch at tick ${t} taken: ${got}`);
      prev = batchId(bt);
    }
    const m = { roundId: rid, entryId: eid, tick: FIRST_AT, stateHash: b32(3), inputChainHash: prev, previousHash: NO_PREVIOUS };
    const body = encodeCheckpoint(m), id = checkpointId(m);
    node.verifier.peers = [spy.url];
    const first = await say(node.port, joinSigned(body, ed25519.sign(id, session)));
    assert.ok(first instanceof Uint8Array, `setup: the first mark receipted: ${first}`);
    for (let i = 0; i < 30 && spy.hits.firstMark < 1; i++) await wait(100);
    const afterFirst = spy.hits.firstMark;
    // control: byte-identical replays of the stored first mark are throttled (#2387)
    const stored = node.round.firstMarkHeld(rid, eid);
    for (let i = 0; i < 5; i++) await say(node.port, stored);
    await wait(1500);
    const afterPlain = spy.hits.firstMark - afterFirst;
    // the attack: the same mark, signed again with a fresh nonce for every frame - each copy valid under the session key
    const N = 20;
    const bytesBefore = spy.hits.bytes;
    for (let i = 0; i < N; i++) {
      const copy = joinSigned(body, signWithNonce(session, id));
      assert.ok(ed25519.verify(copy.subarray(copy.length - 64), id, e.sessionPubkey, { zip215: false }), 'setup: the re-signed copy verifies strictly');
      await say(node.port, copy);
    }
    for (let i = 0; i < 40 && spy.hits.firstMark - afterFirst - afterPlain < N; i++) await wait(100);
    const viaResigned = spy.hits.firstMark - afterFirst - afterPlain;
    console.log('  FACTS:', JSON.stringify({ afterFirst, afterPlain, viaResigned, postedBytes: spy.hits.bytes - bytesBefore, frames: N }));
    assert.ok(viaResigned <= 1,
      `${N} re-signed copies of the held first mark (one 160-byte /play frame each, from the player) made the seat POST /first-mark with the `
      + `input chain to an unreceipted peer ${viaResigned} times (${spy.hits.bytes - bytesBefore} bytes); 5 byte-identical replays: ${afterPlain}`);
  } finally { await spy.close(); await node.close(); }
});
