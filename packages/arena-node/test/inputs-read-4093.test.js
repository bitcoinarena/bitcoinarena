// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4093, spec ruling #4355 part 1: while a shared-world round of protocol 39 runs, the doors that answer an entry's inputs (GET /transcript,
// /replay/transcript, /canonical) answer only a request signed by that entry's session key or a key of the round's committee - 403 to anyone else
// (the copier of wf1489-r50-play-1 read the victim's inputs live there). After the round's end they answer anyone, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, contractFor, opts, presentDay } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_SHARED_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { COPIED_RUN_VERSION } from '../../arena-protocol/src/constants.js';
import { COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { INPUTS_READ_HEADER, inputsReadHeader } from '../../arena-protocol/src/inputs-read.js';

test('#4093 (ruling #4355 1): a running shared-world round answers an entry\'s inputs only to its player or a committee seat', { timeout: 120000 }, async () => {
  const mk = () => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  const a = await mk(); const b = await mk();
  for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
  try {
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      stakeMsat: 0n, federationId: new Uint8Array(32), configHash: TRUCK_SHARED_CONFIG_HASH, protocolVersion: COPIED_RUN_VERSION }, testNow() + 3600000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, rid, c.nodes);
    }
    skipTo(Number(c.committeeTimeMs) + 20);
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: new Uint8Array(32),
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32), copiedRunRule: COPIED_RUN_RULE_HASH };
    const eid = entryId(entry);
    { const r = await fetch(`http://127.0.0.1:${a.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); }
    const b0 = { roundId: rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: [wordsAt(0), wordsAt(1)], liquidations: [], loads: [] };
    a.round.batch(encodeInputBatch(b0));
    const m0 = { roundId: rid, entryId: eid, tick: 2, stateHash: rand(32), inputChainHash: batchId(b0), previousHash: NO_PREVIOUS };
    try { a.round.checkpoint(joinSigned(encodeCheckpoint(m0), ed25519.sign(checkpointId(m0), session))); } catch { /* the mark is not what this test reads */ }
    skipTo(Number(c.startTimeMs) + 5000);
    const q = `round=${toHex(rid)}&entry=${toHex(eid)}`;
    const ask = async (path, headers) => (await fetch(`http://127.0.0.1:${a.port}${path}?${q}`, headers ? { headers } : {})).status;
    const signedBy = async (key, sign) => ({ [INPUTS_READ_HEADER]: await inputsReadHeader({ roundId: rid, entryId: eid, signer: key, sign, atMs: testNow() }) });
    const stranger = ed25519.utils.randomSecretKey();
    const facts = {
      unsigned: { transcript: await ask('/transcript'), replay: await ask('/replay/transcript'), canonical: await ask('/canonical') },
      session: await ask('/transcript', await signedBy(ed25519.getPublicKey(session), (d) => ed25519.sign(d, session))),
      seat: await ask('/replay/transcript', await signedBy(schnorr.getPublicKey(b.round.identity.secret), (d) => schnorr.sign(d, b.round.identity.secret))),
      strangerAsSession: await ask('/transcript', await signedBy(ed25519.getPublicKey(session), (d) => ed25519.sign(d, stranger))),
      strangerOwnKey: await ask('/transcript', await signedBy(ed25519.getPublicKey(stranger), (d) => ed25519.sign(d, stranger))),
    };
    skipTo(Number(roundEndMs(c)) + 1000);
    facts.afterEnd = await ask('/transcript');
    console.log('  FACTS #4093:', JSON.stringify(facts));
    assert.deepEqual(facts.unsigned, { transcript: 403, replay: 403, canonical: 403 }, 'a stranger read a running shared-world round\'s inputs');
    assert.equal(facts.session, 200, 'the player\'s own signed read is refused');
    assert.notEqual(facts.seat, 403, 'a committee seat\'s signed read is refused');
    assert.equal(facts.strangerAsSession, 403);
    assert.equal(facts.strangerOwnKey, 403);
    assert.equal(facts.afterEnd, 200, 'after the round\'s end the transcript is public again');
  } finally { await a.close(); await b.close(); }
});
