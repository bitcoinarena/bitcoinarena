// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r100-attest-1 (find only). The fixed attestor daemon (bin/arena-attestor.mjs handleRound, kanban #3971 / §25A.5) reads the
// other attestors' words for round R from EVERY seat of the round - GET /attestation-word?round=R `words`, up to 64 a seat - and hands them
// all to combine() beside its own word. combine() groups by body and keeps the body the MOST keys signed; it never asks whether that body
// is of round R. One seat (role b: any seat that lists the round, or a drawn one) answers R's word list with the honest attestors' PUBLIC
// words of an older round R2 that all of them signed: R2's body has more signatures than R's (one attestor offline, or the seat's own
// attestor withholding), so combine() answers R2's attestation, the daemon POSTs it as R's /outcome, every seat refuses it ("for round
// R2, not this round"), and the same happens every tick: R is never attested and goes VOID at its deadline, though its threshold signed it.
// SAFE: combined for round R (the caller's own word first), the attestation is R's and stands at a seat for R.
import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { attestWindow as attestWindowRead, combine, wordToJson, wordFromJson } from '../src/attestor.js';
import { decodeAttestation, attestationStands } from '../../arena-protocol/src/attested.js';
import { UPDOWN, UPDOWN_ATTESTOR_KEYS } from '../../arena-node/test/plugins/updown/index.js';

const denseOf = (samples, window) => {
  const sorted = [...samples].sort((a, b) => (a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : 0));
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const until = i + 1 < sorted.length ? sorted[i + 1].atMs : window.endMs;
    for (let t = sorted[i].atMs; t < until; t += 10000n) out.push({ atMs: t, price: sorted[i].price });
  }
  return out;
};
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const edVerify = (sig, msg, key) => verify(null, Buffer.from(msg), { key: Buffer.concat([SPKI, Buffer.from(key)]), format: 'der', type: 'spki' }, Buffer.from(sig));

const Q = 1791598500000n;
const W_R2 = { startMs: Q, endMs: Q + 900000n };             // an older round, all three attestors signed it
const W_R = { startMs: Q + 900000n, endMs: Q + 1800000n };   // this round: A and B signed (2 of 3 - the threshold), C offline
const R2 = new Uint8Array(32).fill(0x22);
const R = new Uint8Array(32).fill(0x11);
const price = (m, cents) => ({ atMs: Q + BigInt(m) * 60000n, price: BigInt(cents) });
const SAMPLES = [price(-2, 8295000), price(5, 8296000), price(20, 8297000)];
const word = (k, roundId, window) => {
  const w = attestWindowRead({ samples: denseOf(SAMPLES, window), roundId, window, attestor: k });
  assert.ok(w.ok, w.why);
  return w;
};

test('#1489 r100-attest-1: one seat\'s GET /attestation-word list of another round\'s public words makes the daemon combine that round, and R is never attested', () => {
  const { A, B, C } = UPDOWN_ATTESTOR_KEYS;
  const manifest = UPDOWN.registration.manifest;
  assert.equal(manifest.attestThreshold, 2);
  // the daemon of A: its own word on R, B's word on R (from an honest seat's relay); C is offline for R
  const mine = word(A, R, W_R);
  const honestSeat = [word(B, R, W_R)];
  // the lying seat's `words`: the three attestors' own, validly signed words on R2 (public: every seat served them for R2)
  const lyingSeat = [word(A, R2, W_R2), word(B, R2, W_R2), word(C, R2, W_R2)].map((w) => wordFromJson(wordToJson(w)));
  // control: without the lying seat, A and B's words combine into R's attestation, which stands for R
  const fair = combine([mine, ...honestSeat], { manifest });
  assert.ok(fair, 'control: A and B (the threshold) combine on R');
  assert.equal(attestationStands(decodeAttestation(fair.bytes), { manifest, roundIdBytes: R, verify: edVerify }).ok, true);
  // the daemon's call (bin/arena-attestor.mjs: all = [mine, ...theirs, ...fromSeats.flat()])
  const att = combine([mine, ...honestSeat, ...lyingSeat], { manifest });
  assert.ok(att, 'nothing combined');
  const st = attestationStands(decodeAttestation(att.bytes), { manifest, roundIdBytes: R, verify: edVerify });
  assert.equal(Buffer.from(att.body.roundId).toString('hex'), Buffer.from(R).toString('hex'),
    `combined for round R, the daemon got round ${Buffer.from(att.body.roundId).toString('hex').slice(0, 16)}'s attestation (${att.signers} signers) - every seat refuses it: ${st.why}`);
  assert.equal(st.ok, true, st.why);
});
