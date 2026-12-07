// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit play-a10-3-1 (gap in #3827, bypass of #2743): GET /transcript keeps its built answer (round.handOver) in a cache of 256
// keys. #3827 keeps a pair with NO batches out of the cache, but any REAL (round, entry) pair with one batch still takes a key, and
// the oldest key is dropped. A seat holds hundreds of public entries (every round it served, kept through the objection and claim
// windows; or a player's own cheap free-round entries with one one-tick batch each). A stranger who asks for 256 of them between
// two asks for one long run makes the seat rebuild that run (every batch row decoded, checked, encoded and hashed) every loop.
// Safe: the long run, asked again unchanged, is not rebuilt because strangers named other real pairs in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, contractFor, opts, presentDay } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

test('audit-play-a10-3-1: GET /transcript of 260 real one-batch entries makes the seat rebuild a long run each loop (gap in #3827)', { timeout: 300000 }, async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey], BigInt(WINDOW_MS), [`http://127.0.0.1:${a.port}`]), stakeMsat: 0n, federationId: new Uint8Array(32) }, testNow() + 3600000);
    const rid = roundId(c);
    assert.equal((await fetch(`http://127.0.0.1:${a.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
    assumeAssigned(a.round, rid, c.nodes);
    skipTo(Number(c.committeeTimeMs) + 20);
    const entryOf = (playerPubkey, worldSecret) => ({ roundId: rid, playerPubkey, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) });
    const join = async (entry) => { const r = await fetch(`http://127.0.0.1:${a.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); return entryId(entry); };
    // the victim's long run
    const eid = await join(entryOf(WINNER.key, WINNER.worldSecret));
    let prev = GENESIS_HASH;
    const N = 2000;
    for (let t = 0; t < N; t++) {
      const bt = { roundId: rid, entryId: eid, previousHash: prev, firstTick: t, ticks: [wordsAt(t)], liquidations: [], loads: [] };
      a.round.batch(encodeInputBatch(bt)); prev = batchId(bt);
    }
    // 260 other real entries of the seat, one one-tick batch each (any public entries the seat holds do the same)
    const others = [];
    for (let i = 0; i < 260; i++) {
      const e = await join(entryOf(rand(32), rand(32)));
      a.round.batch(encodeInputBatch({ roundId: rid, entryId: e, previousHash: GENESIS_HASH, firstTick: 0, ticks: [wordsAt(0)], liquidations: [], loads: [] }));
      others.push(e);
    }
    const db = a.round.db; const prep = db.prepare.bind(db); let builds = 0;
    db.prepare = (sql) => { if (/^SELECT bytes FROM batches WHERE round_id = \? AND entry_id = \? ORDER BY seq$/.test(sql)) builds++; return prep(sql); };
    const base = `http://127.0.0.1:${a.port}`;
    try { await (await fetch(`${base}/transcript?round=00`)).arrayBuffer(); } catch { /* stale keep-alive */ }
    const q = `${base}/transcript?round=${toHex(rid)}&entry=${toHex(eid)}`;
    const ask = async (u) => { const r = await fetch(u); await r.arrayBuffer(); return r; };
    builds = 0;
    const r0 = await ask(q); assert.equal(r0.status, 200); assert.equal(r0.headers.get('x-ticks'), String(N));
    await ask(q);
    assert.equal(builds, 1, 'the second ask of an unchanged run is answered from the cache (#2743)');
    const loops = 3;
    let ms = 0; let runBuilds = 0;
    for (let k = 0; k < loops; k++) {
      for (const e of others) { const r = await ask(`${base}/transcript?round=${toHex(rid)}&entry=${toHex(e)}`); assert.equal(r.headers.get('x-ticks'), '1'); }
      const before = builds;
      const t0 = Date.now(); await ask(q); ms += Date.now() - t0;
      runBuilds += builds - before;
    }
    console.log(`  FACTS: a ${N}-batch run; ${loops} loops of 260 real one-batch entries then the run: ${runBuilds} whole-run rebuilds of the unchanged run, its asks ${ms} ms in all`);
    assert.equal(runBuilds, 0, `the unchanged run was rebuilt ${runBuilds} more times because a stranger named ${260 * loops} real one-batch (round, entry) pairs in between`);
  } finally { await a.close(); }
});
