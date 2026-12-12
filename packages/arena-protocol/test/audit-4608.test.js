// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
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


// kanban #4608 (audit wf20 d0-pat-settle-1): THE #4528 FIX GAVE A POST-CUT FIRST OUTCOME A PER-SEAT WINDOW (its arrival + W) AGAIN.
// Attestor C posts {A,C} on 0 to every seat at t1 (after the common cut), then {B,C} on 1 to three of seven seats 1 ms before t1 + W;
// their hand-on reaches the other four 300 ms later, past THEIR window: four FINAL 0, three VOID - both terminal. Safe: a post-cut first
// outcome's window ends at the market's deadline, an instant every seat shares (its hand-on across it is the #2423 / #3738 peer proof).
const W = Number(CONTRACT.objectionWindowMs);
const t1 = Number(CUT) + 5_000, tLate = t1 + W - 1, tHand = tLate + 300;
const up = attest([A, C], 0), down = attest([B, C], 1);

test('audit-4608: a contradiction timed at a post-cut window end does not split the seats VOID / FINAL', () => {
  assert.ok(tHand < Number(deadlineMs) && tHand > Number(CUT) + 60_000);
  for (const [a, at] of [[up, t1], [down, tLate], [down, tHand]])
    assert.equal(attestationTimely(a, { entryCloseMs: CONTRACT.entryCloseMs, nowMs: BigInt(at), terms: TERMS }).ok, true);
  // with the equivocator rule (version 40, threshold named) and without it (the bare transition)
  for (const extra of [{ protocolVersion: 40, attestThreshold: 2 }, {}]) {
    for (const nowMs of [tHand + 61_000, Number(deadlineMs) + 61_000]) {
      const opts = { deadlineMs, windowMs: CONTRACT.objectionWindowMs, nowMs, cutMs: CUT, ...extra };
      const seatA = marketTransition(null, [{ ...up, receivedMs: t1 }, { ...down, receivedMs: tHand }], opts);
      const seatB = marketTransition(null, [{ ...up, receivedMs: t1 }, { ...down, receivedMs: tLate }], opts);
      console.log('  MEASURED audit-4608:', JSON.stringify({ extra, nowMs, seatA: seatA.state, seatB: seatB.state }));
      assert.equal(seatA.state, seatB.state, 'one attestor split the seats by timing its contradiction at their own window ends');
    }
  }
});

test('audit-4608: a lone post-cut outcome still goes FINAL - at its deadline plus the grace, at every seat alike', () => {
  const opts = { deadlineMs, windowMs: CONTRACT.objectionWindowMs, cutMs: CUT, protocolVersion: 40, attestThreshold: 2 };
  assert.equal(marketTransition(null, [{ ...up, receivedMs: t1 }], { ...opts, nowMs: Number(deadlineMs) - 1 }).state, 'ATTESTED');
  const fin = marketTransition(null, [{ ...up, receivedMs: t1 }], { ...opts, nowMs: Number(deadlineMs) + 60_000 });
  assert.equal(fin.state, 'FINAL'); assert.equal(fin.outcome, 0); assert.equal(fin.atMs, Number(deadlineMs));
  // a first outcome before the cut is unchanged: FINAL at the cut (plus the grace)
  const pre = marketTransition(null, [{ ...up, receivedMs: Number(CUT) - 1_000 }], { ...opts, nowMs: Number(CUT) + 60_000 });
  assert.equal(pre.state, 'FINAL'); assert.equal(pre.atMs, Number(CUT));
});
