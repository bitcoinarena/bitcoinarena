// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 audit q93 (outsider, play) 2b: POST /proof-pull OF A PROVEN ENTRY IS A WHOLE PULL OF EVERY PEER ON EVERY ASK (gap in #2744).
// #2744 keeps a MISS for PROOF_MISS_MS (pullProofOnce); a pull that proves is kept nowhere, and #equivocationProven reads every
// peer's /late-first-mark, /entry-void and /equivocation even when this seat's own records already prove the pair. So for a
// proven entry each stranger's sequential POST /proof-pull is ~3 requests to every peer plus the pair checks - and it is the
// door spreadProof (q93-2) POSTs to every peer once per stranger frame.
// Safe: a seat that already holds the proof answers 'proven' without pulling its peers again.
// (the description of q93-2 follows)
//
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

test('q93-2b: sequential POST /proof-pull of a proven entry pull every peer each time', { timeout: 120000 }, async () => {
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

    // THE STRANGER: 20 POST /proof-pull of the public ids, one after another
    hits.all = 0;
    const eq = { n: 0 };
    const q = `round=${toHex(rid)}&entry=${toHex(eid)}`;
    const said = [];
    for (let i = 0; i < 20; i++) said.push(await (await fetch(`http://127.0.0.1:${a.port}/proof-pull?${q}`, { method: 'POST' })).text());
    console.log('  FACTS q93-2b:', JSON.stringify({ asks: 20, answers: [...new Set(said)], requestsSentOnToThePeer: hits.all }));
    assert.ok(hits.all <= 3, `20 sequential POST /proof-pull of an entry A already proves made A send ${hits.all} requests to the peer`);
  } finally { try { ws && ws.close(); } catch { /* gone */ } await a.close(); await b.close(); peer.close(); }
});
