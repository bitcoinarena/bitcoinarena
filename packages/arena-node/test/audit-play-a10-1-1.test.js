// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit play a10 r1-1 (gap in #3741): the fix keeps the decoded mark chain that Round.equivocation pairs offered marks against, but
// only for MARK_CHAINS_KEEP = 8 (round, entry) pairs, the least recently asked going first. Nine entries that each mark every tick
// and hold one refused stale-head mark, asked in turn, push each other out: every GET /equivocation (and every /play first-mark
// frame naming one of them - secondFirstMark asks round.equivocation before any signature check) decodes the whole chain again.
// Safe: repeat GET /equivocation of unchanged runs costs no more than a lookup, however many entries the asks rotate over -
// 40 requests rotating over 9 such entries cost no more than twice the same 40 over 8 (each ask a lookup either way).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { openStore } from '../src/store.js';
import { threadMs } from './thread-ms.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, GENESIS_HASH, contractFor, opts, presentDay } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const ENTRIES = 9;   // one more than Round.MARK_CHAINS_KEEP
// kanban #5225: each run's length in marks. Nine whole-day runs (10,800 marks) took ~10 min to mark, and the test wrapper's hang guard stopped
// the file at 600 s. 1,000 marks still show a whole-chain decode per ask: with the pre-#4365 8-entry cache put back, 40 asks over 9 entries
// took 242-267 ms against 40-43 ms over 8 (red); with indexed reads ~36 ms either way.
const MARKS = 1000;

test('audit-play-a10-1-1: GET /equivocation rotated over 9 many-mark entries rebuilds a whole chain on every ask (#3741 keeps 8)', { timeout: 900000 }, async () => {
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
    const ticks = MARKS;
    const eids = [], sessions = [];
    const s0 = Date.now();
    // every entry posted before any run is marked: marking blocks the loop for seconds, and a request sent after it can meet a socket the
    // seat closed meanwhile (ECONNRESET)
    for (let n = 0; n < ENTRIES; n++) {
      const session = ed25519.utils.randomSecretKey();
      const entry = { roundId: rid, playerPubkey: new Uint8Array(32).fill(0x10 + n), sessionPubkey: ed25519.getPublicKey(session),
        stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: rand(32),
        vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
        stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
        claimKeyAttestationRef: new Uint8Array(32) };
      const r = await fetch(`http://127.0.0.1:${a.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
      assert.equal(r.status, 201, await r.text());
      eids.push(entryId(entry)); sessions.push(session);
    }
    for (const [n, eid] of eids.entries()) {
      const session = sessions[n];
      const signedMark = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
      // the player's own run: one tick per batch, a mark after every batch (each signed by its own session key)
      let prev = GENESIS_HASH; let prevMark = NO_PREVIOUS;
      for (let t = 0; t < ticks; t++) {
        const bt = { roundId: rid, entryId: eid, previousHash: prev, firstTick: t, ticks: [[65536, t, 0, 0, 0]], liquidations: [], loads: [] };
        a.round.batch(encodeInputBatch(bt));
        prev = batchId(bt);
        const m = { roundId: rid, entryId: eid, tick: t + 1, stateHash: rand(32), inputChainHash: prev, previousHash: prevMark };
        a.round.checkpoint(signedMark(m));
        prevMark = checkpointId(m);
      }
      // ONE stale-head mark naming a parent nobody holds: refused and kept as offered - so equivocation() reads the chain
      const stale = { roundId: rid, entryId: eid, tick: ticks + 100, stateHash: rand(32), inputChainHash: prev, previousHash: rand(32) };
      assert.throws(() => a.round.checkpoint(signedMark(stale)), /chain head/);
    }
    const setupMs = Date.now() - s0;
    const q = (eid) => `http://127.0.0.1:${a.port}/equivocation?round=${toHex(rid)}&entry=${toHex(eid)}`;
    try { await (await fetch(`http://127.0.0.1:${a.port}/equivocation?round=00`)).arrayBuffer(); } catch { /* a stale socket */ }
    // every entry asked once (each chain built once - what the #3741 cache is for)
    for (const eid of eids) await (await fetch(q(eid))).arrayBuffer();

    const burst = async (over) => {
      const h = monitorEventLoopDelay({ resolution: 5 }); h.enable();
      const t0 = threadMs();
      // one after another, rotating over `over` entries - the order a cache of 8 cannot hold 9 in
      for (let i = 0; i < 40; i++) { const r = await fetch(q(eids[i % over])); assert.equal(r.status, 204); await r.arrayBuffer(); }
      const ms = threadMs() - t0; h.disable();
      return { ms, stall: (h.max / 1e6).toFixed(0) };
    };
    await burst(8);   // the first pass over 8 fills whatever a cache of 8 holds; the second is the same 40 asks with nothing left to build
    // the thread's own work, the least of three turns each: 33 ms against 68 ms of a busy machine's clock was one hiccup, not a chain (kanban #7793)
    const eights = [], nines = [];
    for (let turn = 0; turn < 3; turn++) { eights.push(await burst(8)); nines.push(await burst(ENTRIES)); }
    const least = (all) => all.reduce((a, b) => (b.ms < a.ms ? b : a)), eight = least(eights), nine = least(nines);
    console.log(`  FACTS: ${ENTRIES} entries x ${ticks} marks, 1 offered each (setup ${setupMs} ms); 40 GET /equivocation rotating over 8 entries `
      + `${eight.ms.toFixed(1)} ms (longest stall ${eight.stall} ms), over 9 entries ${nine.ms.toFixed(1)} ms (longest stall ${nine.stall} ms)`);
    assert.ok(nine.ms < 2 * eight.ms, `40 strangers' GET /equivocation rotating over ${ENTRIES} unchanged runs held the seat for ${nine.ms.toFixed(1)} ms `
      + `(over 8: ${eight.ms.toFixed(1)} ms) - the #3741 chain cache keeps ${8} and every ask past it decodes a whole chain again`);
  } finally { await a.close(); await b.close(); }
});
