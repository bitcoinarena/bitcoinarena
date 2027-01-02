// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7400: A CLOSE SIGNS THE RUN THE SEAT HOLDS WHEN IT SIGNS. A seat short of a run's last batch and final mark holds its close back and its
// doors take exactly those. Whenever inside the hold they land - between two attempts, while one is replayed, while one waits on a peer, with
// the receipts or without - the seat signs what the run it now holds came to: DELIVERED, never the answer of the shorter one.
import './held-close-open.js';   // before the seat's code is loaded
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';
import { assumeAssigned } from './assignment.js';
import { contractFor, b32, rand, presentDay, WINNER, RANDOMNESS, drivenTape, loaded, bedFrom, say, opts, GENESIS_HASH } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { splitSignedResult, decodePlayerResult } from '../../arena-protocol/src/result.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';

const CUT = 600;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await sleep(5); return !!f(); };
const bytesOf = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

// when: 'between' (no attempt in flight), 'peer-wait' (an attempt waits on one slow peer), 'replay' (an attempt's replay is running, no slow peer)
async function run({ when, receipts }) {
  const secrets = Array.from({ length: 6 }, (_, i) => b32(0x41 + i));
  const served = secrets.map(() => []);
  let marks = Buffer.alloc(0);
  const slow = { on: false, waiting: 0 };
  const stub = http.createServer((req, res) => {
    const m = /^\/p(\d)(\/[^?]*)/.exec(req.url);
    const send = (body) => { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(body); };
    if (m && m[2] === '/receipts') return send(Buffer.concat(served[Number(m[1])].map((r) => Buffer.from(r))));
    if (m && m[2] === '/checkpoints') {
      if (m[1] !== '0' || !slow.on) return send(marks);
      slow.waiting++;
      setTimeout(() => send(marks), 1500);          // inside every deadline (2.5 s): slow, not down
      return undefined;
    }
    res.writeHead(404); return res.end('none');
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${stub.address().port}`;
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, finality: { everyMs: 1000 } });
  try {
    const contract = presentDay({ ...contractFor([a.round.pubkey, ...secrets.map((s) => schnorr.getPublicKey(s))], 3000n, []), stakeMsat: 0n }, testNow() + 45000);
    const rid = roundId(contract);
    a.round.open(contract);
    assumeAssigned(a.round, rid, contract.nodes);
    a.verifier.peers = secrets.map((_, i) => `${at}/p${i}`);

    let worldSecret = null, words = null, score = 0;
    for (let n = 0; n < 256 && !words; n++) {
      const w = Uint8Array.from(WINNER.worldSecret); w[31] = (WINNER.worldSecret[31] + n) & 255;
      const got = drivenTape(seedWordForEntry({ playerPubkey: WINNER.key, worldSecret: w, joinTick: 0 }, RANDOMNESS), WINNER.ticks);
      if (got.outcome === 'DELIVERED' && got.score > 0) { worldSecret = w; words = got.tape; score = got.score; }
    }
    assert.ok(words, 'fixture: no world where the scripted winner delivers');
    const session = ed25519.utils.randomSecretKey();
    const zero = new Uint8Array(32), none = { txid: new Uint8Array(32), outIdx: 0n };
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: 0, worldSecret, vssSharesRef: zero, stakePoint: new Uint8Array(33), feePreimage: zero, stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: zero };
    a.round.enter(entry);
    const eid = entryId(entry);

    const one = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: words.slice(0, CUT), liquidations: [], loads: bedFrom(0) };
    const two = { roundId: rid, entryId: eid, previousHash: batchId(one), firstTick: CUT, ticks: words.slice(CUT), liquidations: [], loads: [] };
    const st = loaded(init(seedWordForEntry(entry, RANDOMNESS)));
    const hashes = {};
    words.forEach((w, t) => { step(st, ...w); if (t + 1 === CUT || t + 1 === words.length) hashes[t + 1] = bytesOf(stateHash(st)); });
    const mark = (tick, batch, previousHash) => ({ roundId: rid, entryId: eid, tick, stateHash: hashes[tick], inputChainHash: batchId(batch), previousHash,
      sessionPubkey: ed25519.getPublicKey(session) });
    const first = mark(CUT, one, NO_PREVIOUS), last = mark(words.length, two, checkpointId(first));
    const receiptOf = (m, secret) => {
      const r = { checkpointId: checkpointId(m), receivedAtMs: BigInt(Math.floor(testNow())), nodePubkey: schnorr.getPublicKey(secret) };
      return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret));
    };
    const signBatch = (b) => signedBatchOf(b, (id) => ed25519.sign(id, session));
    const signMark = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const [ONE, FIRST, TWO, LAST] = [signBatch(one), signMark(first), signBatch(two), signMark(last)];
    marks = Buffer.concat([Buffer.from(FIRST), Buffer.from(LAST)]);        // the six other seats hold the whole run
    secrets.forEach((s, i) => { served[i].push(receiptOf(first, s), receiptOf(last, s)); });

    // this seat got the run up to its first mark; the connection dropped before the last batch and the final mark
    assert.match(String(await say(a.port, ONE)), /^\d+$/, 'fixture: the first batch was taken');
    assert.equal((await say(a.port, FIRST)).length, SIGNED_RECEIPT_BYTES, 'fixture: the first mark was receipted');

    // OBSERVED ONLY: which attempts are in flight and when their replay was handed to the pool; both calls go through unchanged
    const seen = { inFlight: 0, attempts: 0, replaying: 0 };
    const realRetry = a.verifier.retryClose.bind(a.verifier);
    a.verifier.retryClose = async (...x) => { seen.inFlight++; seen.attempts++; try { return await realRetry(...x); } finally { seen.inFlight--; } };
    const realSubmit = a.verifier.pool.submit.bind(a.verifier.pool);
    a.verifier.pool.submit = (job) => { const p = realSubmit(job); if (/:retry:/.test(String(job.key))) { seen.replaying++; const off = () => { seen.replaying--; }; p.then(off, off); } return p; };

    assert.equal(await say(a.port, `close ${toHex(rid)}`), 'closed');
    assert.ok(await until(() => a.round.heldFinalAsk(eid), 30000), 'fixture: the seat holds its close back for the final mark');
    if (when === 'peer-wait') { slow.on = true; assert.ok(await until(() => slow.waiting > 0, 30000), 'fixture: a retried close waits on the slow peer'); }
    else if (when === 'replay') assert.ok(await until(() => seen.replaying > 0, 30000), 'fixture: a retried close is replaying');
    else { assert.ok(await until(() => seen.attempts > 0, 30000)); assert.ok(await until(() => seen.inFlight === 0, 30000), 'fixture: between two attempts'); }
    assert.ok(a.round.heldFinalAsk(eid), 'fixture: the hold still stands when the player comes back');
    assert.equal(a.round.results(rid, eid).length, 0, 'fixture: nothing is signed yet');

    // THE PLAYER COMES BACK INSIDE THE HOLD: feed first, then the held mark, as the page re-offers it - and the doors take both
    const t0 = Date.now();
    const tookBatch = String(await say(a.port, TWO));
    const tookMark = await say(a.port, LAST);
    assert.equal(tookBatch, String(words.length - CUT), 'fixture: the held batch was taken');
    assert.equal(tookMark.length, SIGNED_RECEIPT_BYTES, `fixture: the held mark was receipted: ${typeof tookMark === 'string' ? tookMark : ''}`);
    if (receipts) for (const i of [0, 1, 2, 3]) assert.equal(await say(a.port, served[i][1]), 'held');
    const fedMs = Date.now() - t0;
    const signedWhenFed = a.round.results(rid, eid).length;
    const inFlightWhenFed = seen.inFlight;
    // two whole closes: the one that saw the run grow and the next. 90 s is an emergency stop, not a speed (kanban #8422)
    await until(() => a.round.results(rid, eid).length > 0, 90000);
    const mine = a.round.results(rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(a.round.pubkey)).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body));
    const canonical = a.round.canonicalTranscript(rid, eid);
    return { when, receipts, fedMs, signedWhenFed, inFlightWhenFed, want: `DELIVERED/${score}`, signed: mine.map((x) => `${x.outcome}/${x.score}`),
      canonicalThrough: canonical.throughTick, runTicks: words.length, overFullTranscript: canonical.throughTick === words.length && mine.length === 1 && toHex(mine[0].transcriptHash) === toHex(canonical.hash) };
  } finally { slow.on = false; await a.close(); stub.closeAllConnections?.(); await new Promise((r) => stub.close(r)); }
}

test('control: the last batch and final mark landing between two close attempts are signed DELIVERED', { timeout: 300000 }, async () => {
  const got = await run({ when: 'between', receipts: false });
  console.log('  CONTROL:', JSON.stringify(got));
  assert.deepEqual(got.signed, [got.want]);
});

test('the last batch and final mark landing while an attempt waits on a slow peer are signed DELIVERED too', { timeout: 300000 }, async () => {
  const got = await run({ when: 'peer-wait', receipts: false });
  console.log('  PEER-WAIT:', JSON.stringify(got));
  assert.equal(got.signedWhenFed, 0, 'fixture: the seat held batch and mark before it signed');
  assert.deepEqual(got.signed, [got.want], `the seat held the whole run and its final mark before it signed, and signed ${got.signed}`);
});

test('with the receipts in too, the seat does not sign FAILED over the full canonical transcript of a DELIVERED run', { timeout: 300000 }, async () => {
  const got = await run({ when: 'peer-wait', receipts: true });
  console.log('  PEER-WAIT + RECEIPTS:', JSON.stringify(got));
  assert.equal(got.signedWhenFed, 0, 'fixture: the seat held batch, mark and receipts before it signed');
  assert.deepEqual(got.signed, [got.want], `the seat signed ${got.signed}; over the full canonical transcript: ${got.overFullTranscript}`);
});

test('no slow peer: the feed landing while the attempt replays', { timeout: 300000 }, async () => {
  const got = await run({ when: 'replay', receipts: false });
  console.log('  REPLAY:', JSON.stringify(got));
  assert.deepEqual(got.signed, [got.want], `the seat signed ${got.signed}`);
});
