// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 attacker audit q93 (play): POST /first-mark VERIFIES EVERY CALLER-HANDED RECEIPT, ONE SCHNORR CHECK EACH, NO BOUND.
// The ENTRY_VOID branch of POST /first-mark (server.js) counts receiptsGiven(got) - got.receipt plus the whole got.receipts array -
// through round.receiptSigners, which runs receiptVerifies (a signer_nodes SQL read and a schnorr.verify) for EVERY record, with no
// dedupe per signer and no cap: a record that names the mark's id and a committee key costs a full verify even when the same key was
// counted already. The branch is reached by anyone holding a player's on-time first mark that this seat does not hold and a later
// mark of the same player past the start line - here the player itself, of its own free-round entry: it never sends its first mark,
// so no seat ever holds it, no Void is recorded (0 receipts), and every POST goes the whole way again. An 8 MiB body (BODY_MOST)
// carries ~28,000 such records: tens of seconds of the seat's one thread per request - marks, receipts, settlements of every round
// on the seat wait behind it.
// Safe: the receipts a POST hands in cost at most one check per committee member (or the door refuses the rest) - a request carrying
// thousands of records holds the seat no longer than one carrying a committee's worth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, contractFor, opts, presentDay, PLANTED_FIRST_MARK_DEADLINE } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

async function twoSeats() {
  const mk = (db) => serve(db, { plugins: HOSTED, port: 0, ...opts });
  let a, b;
  const close = async () => { let err; for (const d of [a, b]) if (d) try { await d.close(); } catch (e) { err ??= e; } if (err) throw err; };
  // kanban #5164: a setup that throws closes the seats it started, or their servers hold the test file open forever
  try {
    a = await mk(openStore(':memory:'));
    b = await mk(openStore(':memory:'));
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const c = presentDay({ ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      stakeMsat: 0n, federationId: new Uint8Array(32) }, testNow() + 60000);
    const rid = roundId(c);
    for (const d of [a, b]) {
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
      assumeAssigned(d.round, rid, c.nodes);
    }
    return { a, b, c, rid, close };
  } catch (e) { try { await close(); } catch { /* the setup error is the one to report */ } throw e; }
}

test('wf1489-q93-collusion-play-2: one POST /first-mark with thousands of handed receipts holds the seat one schnorr verify per record', { timeout: 180000 }, async () => {
  const w = await twoSeats();
  try {
    // THE PLAYER'S OWN FREE ENTRY, joined at both seats; its first mark is never sent to any seat
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: w.rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of [w.a, w.b])
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
    const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
    const first = { roundId: w.rid, entryId: eid, tick: 60, stateHash: rand(32), inputChainHash: rand(32), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    const later = { roundId: w.rid, entryId: eid, tick: PLANTED_FIRST_MARK_DEADLINE + 100, stateHash: rand(32), inputChainHash: rand(32), previousHash: rand(32), sessionPubkey: entry.sessionPubkey };
    const firstId = checkpointId(first);
    // RECORDS NAMING THE MARK AND A COMMITTEE KEY, each with a well-formed signature that does not verify (a real BIP-340 signature over
    // something else: its R is a curve point, so every check runs to the end). Distinct bytes (receivedAtMs), not that it matters.
    const sig = schnorr.sign(rand(32), rand(32));
    const record = (i, id) => toHex(joinSignedReceipt(encodeCheckpointReceipt({ checkpointId: id, receivedAtMs: BigInt(1700000000000 + i), nodePubkey: w.b.round.pubkey }), sig));
    const N = 12000;
    const post = async (receipts) => {
      const body = JSON.stringify({ mark: toHex(sign(first)), batches: [], entryVoid: { kind: 'mark', evidence: toHex(sign(later)) }, receipts });
      const t0 = performance.now();
      const r = await fetch(`http://127.0.0.1:${w.a.port}/first-mark`, { method: 'POST', body });
      const got = await r.json();
      return { status: r.status, why: String(got.why || '').slice(0, 80), ms: performance.now() - t0, bytes: body.length };
    };
    // the same size of body whose records name another mark (refused before any curve work), then the attack, then a committee's worth
    const cheap = await post(Array.from({ length: N }, (_, i) => record(i, rand(32))));
    const flood = await post(Array.from({ length: N }, (_, i) => record(i, firstId)));
    const few = await post(Array.from({ length: 2 }, (_, i) => record(i, firstId)));
    const again = await post(Array.from({ length: N }, (_, i) => record(N + i, firstId)));
    const facts = { N, cheap, flood, few, again, holdsMark: w.a.round.holdsMark(firstId), entryVoid: !!w.a.round.entryVoid(eid) };
    console.log('  FACTS wf1489-q93-collusion-play-2:', JSON.stringify(facts));
    assert.equal(facts.entryVoid, false);
    assert.ok(flood.ms < Math.max(10 * cheap.ms, 10 * few.ms, 1000),
      `one POST /first-mark of ${N} handed receipt records (${flood.bytes} bytes) held the seat ${flood.ms.toFixed(0)} ms, the same size naming another mark `
      + `${cheap.ms.toFixed(0)} ms and two records ${few.ms.toFixed(0)} ms - a schnorr verify per record, repeated on every POST (again: ${again.ms.toFixed(0)} ms)`);
  } finally { await w.close(); }
});
