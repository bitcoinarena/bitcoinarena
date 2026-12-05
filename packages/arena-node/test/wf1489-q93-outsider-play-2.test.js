// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 audit q93 (outsider, play) 2: AN UNSIGNED FIRST-MARK FRAME ON /play RE-SPREADS A HELD PROOF TO EVERY PEER, PER FRAME.
// The /play door decodes a first mark (firstMarkOf) and, BEFORE its signature is checked, asks secondFirstMark - which answers
// true for any entry that has an equivocation row - and then calls gatherOnProof(round, entry) for every decoded first mark,
// signed or not. gatherOnProof only joins a gather already running (`gathering`); once one ends, the next frame starts another:
// provenEquivocation is re-checked and spreadProof POSTs /proof-pull to EVERY peer of the round. A peer's POST /proof-pull of a
// proven entry is not kept (pullProofOnce keeps only misses, #2744), so each of those is a whole pull at the peer - GET
// /late-first-mark, /entry-void, /equivocation at each of ITS peers plus the pair checks. A proven entry (any equivocating
// player, or one the attacker makes himself in a free round: two signed tick-0 first marks) and a stranger's junk 400-byte frame
// with a garbage signature: each frame is n-1 POSTs from this seat and ~3(n-1)^2 requests across the committee.
// Safe: a proof this seat already spread is not spread to every peer again for each stranger's unsigned frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, contractFor, opts, presentDay, wait } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('q93-2: a stranger\'s unsigned first-mark frames on /play make the seat POST /proof-pull to every peer, once per frame', { timeout: 120000 }, async () => {
  const mk = () => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  const a = await mk(); const b = await mk();
  for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
  // A COUNTING PEER standing for the rest of the committee: what A sends on
  const hits = { proofPull: 0, all: 0 };
  const peer = createServer((req, res) => {
    hits.all++; if (req.url.startsWith('/proof-pull')) hits.proofPull++;
    res.writeHead(200); res.end('proven');
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  let ws = null;
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)), stakeMsat: 0n, federationId: new Uint8Array(32) }, testNow() + 3600000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
      assumeAssigned(d.round, rid, c.nodes);
    }
    skipTo(Number(c.committeeTimeMs) + 20);
    // THE ENTRY: a free-round player who signed two first marks at tick 0 (the attacker's own entry, or any equivocator's)
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of [a, b]) { const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); }
    const markAt0 = (stateHash) => ({ roundId: rid, entryId: eid, tick: 0, stateHash, inputChainHash: GENESIS, previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey });
    const m1 = markAt0(rand(32)), m2 = markAt0(rand(32));
    a.round.checkpoint(joinSigned(encodeCheckpoint(m1), ed25519.sign(checkpointId(m1), session)));
    assert.throws(() => a.round.checkpoint(joinSigned(encodeCheckpoint(m2), ed25519.sign(checkpointId(m2), session))), /equivocation/);
    assert.equal(a.round.provenEquivocation(rid, eid), true, 'A holds the proof');
    a.verifier.peers = [`http://127.0.0.1:${peer.address().port}`];

    // THE STRANGER: no key - a first mark of that public entry id with a made-up state and 64 random signature bytes
    ws = new WebSocket(`ws://127.0.0.1:${a.port}/play`);
    await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
    const N = 20;
    const answers = [];
    for (let i = 0; i < N; i++) {
      const junk = joinSigned(encodeCheckpoint(markAt0(rand(32))), rand(64));
      answers.push(await new Promise((ok) => { ws.once('message', (d) => ok(d.toString().slice(0, 40))); ws.send(junk); }));
      await wait(60);   // the spread before it has ended
    }
    await wait(300);
    console.log('  FACTS q93-2:', JSON.stringify({ unsignedFrames: N, answers: [...new Set(answers)], proofPullPostsSentOnToThePeer: hits.proofPull, requestsSentOn: hits.all }));
    assert.ok(hits.proofPull <= 2, `${N} unsigned first-mark frames from a stranger made A POST /proof-pull to the peer ${hits.proofPull} times (each a whole pull there)`);
  } finally { try { ws && ws.close(); } catch { /* gone */ } await a.close(); await b.close(); peer.close(); }
});
