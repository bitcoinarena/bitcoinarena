// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4834 (kanban #4834, wf20 f0-outsider-settle 1): A STRANGER FRAMES AN HONEST SEAT WITH ITS OWN FINAL SIGNATURE, REPLAYED LATE.
// GET /final-sig is public and signs FINAL fresh at the asker's moment (finalSignatureNow). A stranger keeps that answer and
// POSTs it to another seat of the round a minute later. server.js takeFinalSig runs finalSigFault, which calls it "outside the
// 5 s tolerance of the receiving seat's clock" with evidence: true, and round.putFinalSig keeps it in final_sig_evidence, served
// on GET /final-sig-evidence as evidence against the signer (§13A rule 3) - though the signer signed after final_after, on time,
// and only the stranger delivered it late. Up to FINAL_SIG_EVIDENCE_PER_SIGNER such rows fill the seat's evidence slots too.
// SAFE: a FINAL signed after final_after and merely delivered late (a replay anyone can make) is no evidence against its signer.
// (Same path as POST /final-sig: finalSigFault -> putFinalSig; window-fixture cannot load on this tree, nextblock is not in it.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { signFinalSig, finalSigFault, decodeFinalSig, splitSignedFinalSig } from '../../arena-protocol/src/final-sig.js';

const rand = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (Math.random() * 256) | 0; return b; };

test('a seat\'s on-time FINAL, replayed late by a stranger, is not kept as evidence against that seat', () => {
  const roundId = rand(32), entryId = rand(32), runId = rand(32);
  const seats = Array.from({ length: 7 }, () => rand(32));
  const committee = seats.map((s) => schnorr.getPublicKey(s));
  const finalAfterMs = 1_800_000_000_000n;
  const honest = seats[1];
  // the honest seat's answer to a stranger's GET /final-sig: signed 10 s after final_after, at its clock
  const signedAt = finalAfterMs + 10_000n;
  const bytes = signFinalSig({ roundId, entryId, runId, signerPubkey: committee[1], signedAtMs: signedAt }, (d) => schnorr.sign(d, honest));
  const verify = (sg, m, k) => schnorr.verify(sg, m, k);
  // on time it counts
  assert.equal(finalSigFault({ bytes, seenMs: Number(signedAt) + 1000 }, { roundId, entryId, runId, committee, finalAfterMs, verify }), null);
  // the stranger posts it 60 s later to another seat (POST /final-sig): what that seat's takeFinalSig does with it
  const seenMs = Number(signedAt) + 60_000;
  const fault = finalSigFault({ bytes, seenMs }, { roundId, entryId, runId, committee, finalAfterMs, verify });
  const round = new Round(openStore(':memory:'));
  const kept = round.putFinalSig(roundId, entryId, decodeFinalSig(splitSignedFinalSig(bytes).body), bytes, fault, seenMs);
  const against = round.finalSigEvidence(roundId, entryId);
  console.log(`  fault: ${fault && fault.why} (evidence ${fault && fault.evidence}); putFinalSig: ${kept}; evidence rows against the honest seat: ${against.length}`);
  assert.ok(!(fault && fault.evidence), 'a late delivery is not the signer\'s fault: no evidence');
  assert.equal(against.length, 0, 'GET /final-sig-evidence shows nothing against the seat that signed on time');
});
