// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 refute 2 of #1532 (after 790fb8184): a STRANGER - no entry, no seat key, nothing held - fills the whole relay pool
// through PUT /slash. The slash door checks only that the proof's id matches and that the evidence decodes as a result whose id the
// proof names; no signature, no committee, no held round or entry. Each junk proof is 431 bytes and distinct. RELAY_SLASH_RESERVE
// keeps a part of the pool from transcripts, but nothing keeps a part from slash proofs, and pruneRelayed never deletes a slash proof
// (no round read from its bytes). So once the pool is full every honest transcript (and every real slash proof) gets 507, for ever.
// Safe behaviour: junk proofs from one stranger cannot shut the transcript door, and are not kept for ever.
// The door now takes a proof only for a held round, against a seat of its committee, with that seat's own signature: the junk is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.ARENA_RELAY_MOST = String(512 * 1024);   // a small pool so the test is quick; the live 256 MiB fills the same way
const { serve } = await import('../src/server.js');
const { pruneRelayed, DAY_MS } = await import('../src/transcript-prune.js');
// 2.0 (kanban #1489 port of #1917): PUT /slash takes a complete fraud proof (5A.3B), its id H(fraud_proof)
const { encodeSlashProof, joinSlashEvidence, encodeFraudProof, fraudProofHash } = await import('../../arena-protocol/src/slash.js');
const fraudOf = (evidence) => { const bytes = encodeFraudProof({ evidence }); return { id: toHex(fraudProofHash(bytes)), bytes }; };
const { encodePlayerResult, joinSignedResult, resultId } = await import('../../arena-protocol/src/result.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const { decodeTranscript, transcriptHashFor } = await import('../../arena-protocol/src/transcript.js');
const { HOSTED } = await import('./plugins/hosted.js');
const { BOND, playedRound } = await import('./forfeit-round.js');

test('a stranger fills the relay pool with unsigned junk slash proofs; honest transcripts get 507 and the junk is never pruned', async () => {
  const w = playedRound(), db = w.stores[0], accused = w.seats[1];
  const honest = accused.canonicalTranscript(w.rid, w.player.eid).bytes;
  const r = (n) => new Uint8Array(randomBytes(n));
  const seat = await serve(db, { port: 0, plugins: HOSTED, advertsFor: () => new Map([[toHex(accused.pubkey), { nodePubkey: accused.pubkey, bondTxid: BOND.txid, bondVout: BOND.vout }]]) });
  const url = (path) => `http://127.0.0.1:${seat.port}${path}`;
  const putAt = async (path, bytes) => { const x = await fetch(url(path), { method: 'PUT', body: bytes }); await x.text(); return x.status; };
  const pooled = () => db.prepare('SELECT COUNT(*) AS n FROM relayed').get().n;
  // a proof with a made-up signature: of a round of its own, or (every id being public) of the held round against one of its seats
  const named = transcriptHashFor(decodeTranscript(honest), w.contract.protocolVersion);
  const junkProof = (roundId, nodePubkey) => {
    const res = { roundId, playerPubkey: w.player.entry.playerPubkey, outcome: 'DELIVERED', score: 1, transcriptHash: named, simCoreHash: r(32), nodePubkey };
    const proof = { roundId, playerPubkey: res.playerPubkey, nodePubkey, transcriptHash: res.transcriptHash, signedResultId: resultId(res), bondTxid: BOND.txid, bondVout: BOND.vout };
    return fraudOf(joinSlashEvidence(encodeSlashProof(proof), joinSignedResult(encodePlayerResult(res), r(64))));
  };
  try {
    const answers = [];
    for (let i = 0; i < 100; i++) {
      for (const p of [junkProof(r(32), r(32)), junkProof(w.rid, accused.pubkey)]) answers.push(await putAt(`/slash/${p.id}`, p.bytes));
    }
    console.log(`junk slash proofs from a stranger sent: ${answers.length}, answered ${[...new Set(answers)].join(' ')}, kept ${pooled()}`);
    assert.equal(answers.length, 200);
    assert.deepEqual(answers.filter((s) => !(s >= 400 && s < 500)), [], 'every junk proof is refused');
    assert.equal(pooled(), 0, 'the pool holds none of them');
    const path = `/transcript/${toHex(named)}`;
    const got = await putAt(path, honest);
    console.log(`honest transcript after the slash flood: ${got}`);
    assert.equal(got, 201, `an honest transcript was refused with ${got} after a stranger's unsigned slash proofs`);
    const back = await fetch(url(path));
    assert.equal(toHex(new Uint8Array(await back.arrayBuffer())), toHex(honest));
    // a year on, after the hourly prune, the door is still open
    const pr = pruneRelayed({ db, nowMs: Date.now() + 365 * DAY_MS });
    const later = await putAt(path, honest);
    console.log(`prune a year later deleted ${pr.deleted}; honest transcript then: ${later}`);
    assert.ok(later === 200 || later === 201, `refused (${later}) a year later`);
  } finally { await seat.close(); }
});
