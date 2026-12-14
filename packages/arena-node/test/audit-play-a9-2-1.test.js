// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit 2026-11-28 play round 2, finding 1: THE #3057 DOOR CACHE HOLDS AN ANSWER 500 MS, SO A STRANGER WHO ASKS ONCE EVERY 520 MS GETS A
// WHOLE REBUILD ON EVERY ASK (the fix of #3057 does not hold against its own attack rate). #3057 put GET /canonical and GET /replay/transcript
// behind DOOR_CACHE, whose answers live DOOR_CACHE_MS (500 ms). A closed run's chain does not change, yet every ask that comes after
// the half second decodes, checks, encodes and hashes the whole run again on the seat's one thread (round.canonicalTranscript;
// readTranscript) - #3057's "a few requests per second keep the seat's thread busy", now at two per second per run.
// Safe: an unchanged run is not rebuilt for every spaced ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, contractFor, opts, presentDay } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';

test('audit-play-a9-2-1: a stranger asking GET /canonical every 520 ms makes the seat rebuild an unchanged run on every ask', { timeout: 300000 }, async () => {
  const mk = () => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  const a = await mk(); const b = await mk();
  for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)), stakeMsat: 0n, federationId: new Uint8Array(32) }, testNow() + 3600000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
      assumeAssigned(d.round, rid, c.nodes);
    }
    skipTo(Number(c.committeeTimeMs) + 20);
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of [a, b]) { const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); }
    // the first mark at tick 0 over the genesis chain, then the run one tick per batch, then a mark at its end
    const signedMark = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const receiptFrom = (secret, id) => { const r = { checkpointId: id, nodePubkey: schnorr.getPublicKey(secret), receivedAtMs: BigInt(testNow()) };
      return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)); };
    let prev = GENESIS_HASH;
    const ticks = Math.min(BLOCK_TICKS, 10800);
    const b0 = { roundId: rid, entryId: eid, previousHash: prev, firstTick: 0, ticks: [wordsAt(0)], liquidations: [], loads: [] };
    a.round.batch(encodeInputBatch(b0)); prev = batchId(b0);
    const m0 = { roundId: rid, entryId: eid, tick: 1, stateHash: rand(32), inputChainHash: prev, previousHash: NO_PREVIOUS };
    a.round.checkpoint(signedMark(m0));
    for (let t = 1; t < ticks; t++) {
      const bt = { roundId: rid, entryId: eid, previousHash: prev, firstTick: t, ticks: [wordsAt(t)], liquidations: [], loads: [] };
      a.round.batch(encodeInputBatch(bt));
      prev = batchId(bt);
    }
    const m1 = { roundId: rid, entryId: eid, tick: ticks, stateHash: rand(32), inputChainHash: prev, previousHash: checkpointId(m0) };
    a.round.checkpoint(signedMark(m1));
    for (const m of [m0, m1]) a.round.takeReceipt(receiptFrom(b.round.identity.secret, checkpointId(m)));
    { const cc = a.round.canonicalTranscript(rid, eid); console.log('  direct canonical ticks', cc.ticks, 'marks', cc.marks); }
    try { await (await fetch(`http://127.0.0.1:${a.port}/canonical?round=00`)).arrayBuffer(); } catch { /* a stale socket */ }
    let builds = 0;
    const orig = a.round.canonicalTranscript.bind(a.round);
    a.round.canonicalTranscript = (...args) => { builds++; return orig(...args); };
    const q = `http://127.0.0.1:${a.port}/canonical?round=${toHex(rid)}&entry=${toHex(eid)}`;
    const rq = `http://127.0.0.1:${a.port}/replay/transcript?round=${toHex(rid)}&entry=${toHex(eid)}`;
    const r0 = await fetch(q); const body0 = await r0.arrayBuffer();
    assert.equal(r0.status, 200, Buffer.from(body0).toString());
    builds = 0;
    const h = monitorEventLoopDelay({ resolution: 5 }); h.enable();
    const asks = 12; let busy = 0; let replayBusy = 0;
    const t0 = Date.now();
    for (let i = 0; i < asks; i++) {
      await new Promise((ok) => setTimeout(ok, 520));
      const s = Date.now(); const r = await fetch(q); await r.arrayBuffer(); busy += Date.now() - s;
      assert.equal(r.status, 200);
      const s2 = Date.now(); await (await fetch(rq)).arrayBuffer(); replayBusy += Date.now() - s2;
    }
    const allMs = Date.now() - t0; h.disable();
    console.log(`  FACTS: a ${ticks}-tick run in ${ticks} one-tick batches, chain unchanged; ${asks} GET /canonical + ${asks} GET /replay/transcript, one pair every 520 ms: `
      + `${builds} canonical rebuilds, /canonical ${busy} ms, /replay/transcript ${replayBusy} ms of ${allMs} ms (${Math.round(100 * (busy + replayBusy) / allMs)} % of the time); longest stall ${(h.max / 1e6).toFixed(0)} ms`);
    assert.ok(builds <= 2, `an unchanged run was rebuilt ${builds} times for ${asks} spaced GET /canonical asks (DOOR_CACHE_MS 500 ms is all the #3057 fix holds)`);
  } finally { await a.close(); await b.close(); }
});
