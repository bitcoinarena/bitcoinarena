// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HALT, PROVEN BY THE SEATS (spec §23A.5 "How a halt is proven", RULED 2026-10-14) - rehearsal 17's case:
// a federation of four (3 of 4) whose g2 and g3 left, so no 2f + 1 can sign for it; nine census seats observe it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash } from '../src/hash.js';
import { signHaltObservation, decodeHaltObservation, encodeHaltObservation, haltProof, haltQuorum, signGuardianHaltObservation } from '../src/halt-proof.js';

const key = (s) => { const secret = taggedHash('TEST/halt', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const seats = Array.from({ length: 9 }, (_, i) => key(`seat${i}`));
const peer = (i) => Uint8Array.from([2, ...taggedHash('TEST/peer', Uint8Array.of(i))]);
const federationId = taggedHash('TEST/fed', Uint8Array.of(1));
const nodes = [0, 1, 2, 3].map((i) => key(`node${i}`));
const record = { federationId, guardians: [0, 1, 2, 3].map((i) => ({ peerKey: peer(i), nodePubkey: nodes[i].pub })) };
// g0 and g1 sign their own view in the halt window, each seeing the other (kanban #1289: answering is signing)
const gview = (i, seen) => signGuardianHaltObservation({ federationId, session: 41, firstHeight: 341, height: 352, peersSeen: seen.map(peer), guardian: peer(i) },
  (h) => schnorr.sign(h, nodes[i].secret));
const observe = (seat, over = {}) => signHaltObservation({ federationId, session: 41, firstHeight: 341, height: 351, answering: [peer(0), peer(1)],
  observer: seat.pub, ...over }, (h) => schnorr.sign(h, seat.secret));
const census = seats.map((s) => s.pub);
const opts = { record, censusSeats: census, abandonBlocks: 10, verify, guardianObservations: [gview(0, [1]), gview(1, [0])] };

test('a majority of the census seats observing one session for abandon_blocks proves the halt; the guardians that signed and see each other are not slashed', () => {
  assert.equal(haltQuorum(9), 5); assert.equal(haltQuorum(4), 5); assert.equal(haltQuorum(14), 8);
  const four = haltProof(seats.slice(0, 4).map((s) => observe(s)), opts);
  assert.equal(four.ok, false); assert.match(four.why, /4 seat\(s\) observe the halt at one session, and 9 active seats need 5/);
  const p = haltProof(seats.slice(0, 5).map((s, i) => observe(s, { firstHeight: 340 + i, height: 351 + i })), { ...opts, guardianObservations: [gview(0, [1]), gview(1, [0])].map((o) => ({ ...o })) });
  assert.equal(p.ok, true, p.why);
  assert.equal(p.session, 41); assert.equal(p.observers, 5);
  assert.equal(p.haltHeight, 344, 'the latest first_height: no seat is believed to have seen it before the others');
  assert.deepEqual(p.abandoned.map((k) => k[1]), [peer(2)[1], peer(3)[1]], 'g2 and g3 are abandoned by the halt itself');
  assert.equal(p.answered.length, 2, 'g0 and g1 signed through the halt, each seeing the other: not slashed');
});

test('it is not a proof: a short span, a stranger, a forged signature, two sessions split, or a session after S', () => {
  const short = haltProof(seats.slice(0, 5).map((s) => observe(s, { firstHeight: 345 })), opts);
  assert.match(short.why, /spans 6 blocks, short of abandon_blocks 10/);
  const stranger = key('not a seat');
  assert.equal(haltProof([...seats.slice(0, 4).map((s) => observe(s)), observe(stranger)], opts).ok, false);
  const forged = { ...observe(seats[4]), signature: new Uint8Array(64) };
  assert.equal(haltProof([...seats.slice(0, 4).map((s) => observe(s)), forged], opts).ok, false);
  const split = haltProof([...seats.slice(0, 3).map((s) => observe(s)), ...seats.slice(3, 6).map((s) => observe(s, { session: 42 }))], opts);
  assert.equal(split.ok, false, 'three and three at two sessions: no five agree');
  const slow = haltProof(seats.slice(0, 6).map((s) => observe(s)), { ...opts, laterSession: 42 });
  assert.match(slow.why, /session 42 is after the halted session 41: the federation is slow, not halted/);
  // a seat counted once however often it posts
  assert.equal(haltProof([...Array(5)].map(() => observe(seats[0])), opts).ok, false);
});

test('an observation round-trips its bytes, its answering peers sorted', () => {
  const o = observe(seats[0], { answering: [peer(1), peer(0)] });
  const back = decodeHaltObservation(encodeHaltObservation(o));
  assert.equal(back.session, 41); assert.equal(back.answering.length, 2);
  assert.deepEqual(back.answering.map((k) => k[1]), [...o.answering].map((k) => k[1]));
  assert.throws(() => encodeHaltObservation({ ...o, firstHeight: 400 }), /first seen after/);
});

// kanban #6725: ONLY A VERIFIED OBSERVATION COUNTS AGAINST ITS SIGNER - the name in an unverified one is anybody's to write.
{
const honest = seats.slice(0, 7), dishonest = seats[7];
const eight = { ...opts, censusSeats: census.slice(0, 8) };
// what the dishonest seat writes: an honest signer's observation (the true one's bytes, or another height) under a signature that is none
const junk = (o, n, later) => Array.from({ length: n }, (_, k) => ({ ...o, height: o.height + (later ? k + 1 : 0), signature: new Uint8Array(64).fill(k + 1) }));

test('#6725 forged observations naming honest seats before their true ones take no seat\'s word away', () => {
  const trueOnes = [...honest, dishonest].map((s) => observe(s));
  const plain = haltProof(trueOnes, eight);
  assert.equal(plain.ok, true, plain.why);
  for (const [n, later] of [[2, false], [2, true], [20, false], [20, true]]) {
    const p = haltProof([...trueOnes.slice(0, 7).flatMap((o) => junk(o, n, later)), ...trueOnes], eight);
    assert.equal(p.ok, true, `${n} forged per honest seat: ${p.why}`);
    assert.deepEqual([p.observers, p.observerKeys, p.abandoned, p.id], [plain.observers, plain.observerKeys, plain.abandoned, plain.id]);
  }
});

test('#6725 forged guardian observations before a guardian\'s true one do not have it abandoned', () => {
  const trueViews = [gview(0, [1]), gview(1, [0])], list = honest.map((s) => observe(s));
  for (const [n, later] of [[2, false], [2, true], [20, false], [20, true]]) {
    const views = [...trueViews.flatMap((o) => junk(o, n, later)), ...trueViews];
    for (const given of [{ guardianObservations: views }, { guardianObservations: [], ownGuardianObservations: views }]) {
      const p = haltProof(list, { ...eight, ...given });
      assert.deepEqual([p.ok, p.signers, p.answered.length, p.abandoned.length], [true, 2, 2, 2], `${n} forged per guardian`);
    }
  }
});

test('#6725 an exact copy of an observation is checked once, true or forged', () => {
  for (const one of [observe(honest[0]), junk(observe(honest[0]), 1, false)[0]]) {
    let checks = 0;
    haltProof(Array(2001).fill(one), { ...eight, guardianObservations: [], verify: (s, m, k) => { checks++; return verify(s, m, k); } });
    assert.equal(checks, 1);
  }
});
}
