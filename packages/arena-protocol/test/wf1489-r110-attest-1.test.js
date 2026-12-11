// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r110 attest 1 (find-only): ONE ATTESTOR SPLITS THE SEATS AFTER THE COMMON CUT (#4114, version 40).
// A market whose deadline lies past resolve + W (any manifest with deadlineAfterResolveMs > 600 s, allowed up to 7 days): on a near
// tie honest A signs outcome 0, honest B signs outcome 1 (2 of 3 fixed attestors). Attestor C withholds its word until after the cut,
// then posts {A,C} on 0 to seat 1 and {B,C} on 1 to seat 2 at the same moment. Each attestation stands and is timely (before the
// deadline). After the cut withoutEquivocators counts nothing, and transitionOver takes each seat's FIRST held outcome as final at
// once (finalAtMs = the cut, already passed): the hand-on of the other one is "after the window" at both seats. Seat 1 goes FINAL 0,
// seat 2 FINAL 1 - with the very same evidence held at both. Safe: two seats holding the same attestations reach the same state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, sign, verify } from 'node:crypto';
import { encodeManifest, decodeManifest, manifestBodyId, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../src/manifest.js';
import { encodeAttestation, decodeAttestation, attestationBodyId, attestationStands, attestationTimely, marketTransition, marketCutOf,
  marketTimes } from '../src/attested.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const verifyEd = (sig, msg, key) => verify(null, Buffer.from(msg), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const kp = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const [A, B, C] = [kp(), kp(), kp()].sort((x, y) => Buffer.compare(Buffer.from(x.pub), Buffer.from(y.pub)));
const DEV = kp();
// one hour for the attestors after resolution (1 minute to 7 days allowed), the fixed 600 s window
const TERMS = { nodeFeeBps: 40, donationBps: 60, question: 'Up or down?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 3600000n, sourceRule: 'median' };
const BODY = { gameName: 'updown-hour', gameDevPubkey: DEV.pub, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
  cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
  clients: [], gameDonationSetId: b32(0xd0), outcomes: ['Up', 'Down'], attestors: [A.pub, B.pub, C.pub], attestThreshold: 2, marketTerms: TERMS };
const MANIFEST = decodeManifest(encodeManifest({ ...BODY, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(BODY)), DEV.key)) }));
const ROUND = b32(0x77);
const CONTRACT = { protocolVersion: 40, entryCloseMs: 1_000_000n, objectionWindowMs: 600_000n };
const { resolveAtMs, deadlineMs } = marketTimes({ entryCloseMs: CONTRACT.entryCloseMs, terms: TERMS });
const CUT = marketCutOf(CONTRACT, TERMS);
const attest = (by, outcome) => {
  const body = { roundId: ROUND, outcome, observedAtMs: resolveAtMs };
  return decodeAttestation(encodeAttestation({ ...body, signatures: by.map((a) => ({ key: a.pub, signature: new Uint8Array(sign(null, Buffer.from(attestationBodyId(body)), a.key)) })) }));
};

test('r110-attest-1: two seats holding the same two attestations after the common cut reach one state', () => {
  const up = attest([A, C], 0), down = attest([B, C], 1);        // C co-signs both honest near-tie words
  const t1 = Number(CUT) + 5_000, t2 = t1 + 400;                    // after the cut, before the deadline: each seat's first, then the hand-on
  // what a seat's POST /outcome checks (server.js holdOutcome): both stand and both are timely at their arrival
  for (const [a, at] of [[up, t1], [down, t1], [up, t2], [down, t2]]) {
    assert.equal(attestationStands(a, { manifest: MANIFEST, roundIdBytes: ROUND, verify: verifyEd }).ok, true);
    assert.equal(attestationTimely(a, { entryCloseMs: CONTRACT.entryCloseMs, nowMs: BigInt(at), terms: TERMS }).ok, true);
  }
  const opts = { deadlineMs, windowMs: CONTRACT.objectionWindowMs, nowMs: t2 + 61_000, protocolVersion: 40, attestThreshold: 2, cutMs: CUT };
  const seat1 = marketTransition(null, [{ ...up, receivedMs: t1 }, { ...down, receivedMs: t2 }], opts);
  const seat2 = marketTransition(null, [{ ...down, receivedMs: t1 }, { ...up, receivedMs: t2 }], opts);
  const got = { cut: String(CUT), deadline: String(deadlineMs), seat1: [seat1.state, seat1.outcome], seat2: [seat2.state, seat2.outcome] };
  console.log('  MEASURED r110-attest-1:', JSON.stringify(got));
  assert.deepEqual(got.seat1, got.seat2, 'one attestor split the seats: each went FINAL on the outcome it received first after the cut');
});
