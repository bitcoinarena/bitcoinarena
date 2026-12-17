// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 collusion-play 1: ONE COLLUDING SEAT + THE PLAYER BYPASS THE MARK LAG CLOCK (#2826/#3568/#3704) THROUGH THE HELD-BACK FINAL MARK.
// The player stops marking at tick 60 and plays the tail of its run (ticks 60..119) long after the round clock passed it - an honest
// seat refuses that late mark ("behind this seat's clock"). The colluding seat A receipts it anyway and serves it at /checkpoints and its
// receipt at /receipts. At the close the honest seat B's receipt pull finds A's receipt of a mark B has not got, #peerFinalMark takes the
// mark from A (one seat's word), puts a held final ask, and the checkpoint door takes "the held mark" after the close with NO lag check.
// SAFE: a mark this honest seat refused live as played behind the clock is never receipted by it after the close on one peer's word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { testNow, skipTo, skipBy } from './test-clock.js';
import { presentDay, rand, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, contractFor, say, opts, wait, RANDOMNESS } from './window-fixture.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from './cores/counter.js';
import { assumeAssigned } from './assignment.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const [LOW] = CONFIGS;

async function setup() {
  const mk = () => serve(openStore(':memory:'), { plugins: [NEXTBLOCK, COUNTER_GAME], port: 0, ...opts, finality: { everyMs: 100 } });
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
    return { a, b, c, rid, eid, played: ad.result(st), B1: sb(b1), M1: sign(m1), B2: sb(b2), M2: sign(m2),
      close };
  } catch (e) { await close(); throw e; }
}

const look = (w, d) => ({
  results: [...new Set(d.round.results(w.rid, w.eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))],
  signers: new Set(d.round.results(w.rid, w.eid).map((r) => toHex(r.nodePubkey))).size,
  finality: resultFinality(d.round, w.rid, w.eid).state });


test('q92-1: a mark refused live as played behind the clock is not receipted after the close because one colluding seat holds it', { timeout: 110000 }, async () => {
  const w = await setup();
  try {
    for (const d of [w.a, w.b]) { await say(d.port, w.B1); assert.ok((await say(d.port, w.M1)) instanceof Uint8Array, 'M1 receipted'); }
    const tM1 = testNow();
    // THE PLAYER WAITS: the round clock runs far past tick 120 (well over MARK_LAG_TICKS + start deadline behind)
    skipBy(30000);
    await say(w.b.port, w.B2);                                   // batches carry no lag rule
    const live = await say(w.b.port, w.M2);                      // CONTROL: the honest seat refuses the late mark live
    console.log('  LIVE at honest B:', typeof live === 'string' ? live.slice(0, 160) : 'receipt');
    assert.equal(typeof live, 'string');
    assert.match(live, /behind/, 'the honest seat did not refuse the late mark for lag');
    // THE COLLUDING SEAT A: modified code, receipts the late mark (its clock read as the run's own)
    await say(w.a.port, w.B2);
    const realNow = w.a.round.now;
    w.a.round.now = () => tM1 + 2000;
    const colluded = w.a.round.checkpoint(w.M2);
    w.a.round.now = realNow;
    assert.ok(colluded instanceof Uint8Array, 'the colluding seat holds the mark');
    assert.equal(w.b.round.checkpoints(w.rid, w.eid).count, 1, 'B holds only M1 before the close');
    for (const d of [w.a, w.b]) assert.equal(await say(d.port, `close ${toHex(w.rid)}`), 'closed');
    for (let t = Date.now(); Date.now() - t < 25000; await wait(250)) {
      if (w.b.round.checkpoints(w.rid, w.eid).count > 1) break;
      if (w.b.round.results(w.rid, w.eid).length) break;
    }
    await wait(1500);
    const facts = { bMarks: w.b.round.checkpoints(w.rid, w.eid).count, bHeld: !!w.b.round.heldFinalAsk(w.eid), a: look(w, w.a), b: look(w, w.b), played: w.played };
    console.log('  FACTS q92-1:', JSON.stringify(facts));
    assert.equal(facts.bMarks, 1, `the honest seat receipted after the close the mark it refused live as played behind the clock, on one colluding seat's word: ${JSON.stringify(facts)}`);
  } finally { await w.close(); }
});
