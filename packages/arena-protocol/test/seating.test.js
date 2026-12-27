// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RESERVE SEATS (§5A.7): the draw, PRESENT, the seated, the SEATING certificate and its equivocation, on the
// protocol's own code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { drawnForRole } from '../src/sortition.js';
import { signPresent, verifyPresent, decodePresent, seatedFrom, signSeating, encodeSeatingCertificate, verifySeating,
  seatingEquivocation, seatingCloseMs, seatedThreshold, seatingId, signSeen, decodeSeatingCertificate, seatingSignedTwice, verifyJustification,
  encodeJustification, decodeJustification, signSeatingBound, seatingSignedId, justificationHash, seatingBrings, seatingBytes, seatingNamed, seatingCopies, seatingLater, seatingMoved, seatingProofs, seatingStanding, SEATING_SIGNATURES_MOST, listsOfRound, certificateLists } from '../src/seating.js';
import { toHex } from '../src/hash.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const drawn = nodes.map((n) => n.pubkey);
const sign = (n) => (m) => schnorr.sign(m, n.secret);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const roundId = new Uint8Array(32).fill(0x42);
const cert = (seated, signers = seated) => encodeSeatingCertificate({ roundId, role: 'game', seated,
  signatures: signers.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId, role: 'game', seated }, sign(nodes.find((n) => n.pubkey === k))) })) });
const check = { roundId, role: 'game', drawn, slots: 7, verify };

test('a role draws 9 for 7 seats and 3 for 2 - two reserves, never past 2 x threshold - 1', () => {
  assert.equal(drawnForRole({ gameVerifySlots: 7, settlementSlots: 7 }, 'game'), 9);
  assert.equal(drawnForRole({ gameVerifySlots: 7, settlementSlots: 7 }, 'settlement'), 9);
  assert.equal(drawnForRole({ gameVerifySlots: 2, settlementSlots: 2 }, 'settlement'), 3);
  for (const slots of [2, 7]) assert.ok(2 * seatedThreshold(slots) > drawnForRole({ gameVerifySlots: slots }, 'game'));
});

test('PRESENT: signed by the node it names, for one round and role; anything else refused', () => {
  const p = signPresent({ roundId, role: 'settlement', nodePubkey: nodes[3].pubkey }, sign(nodes[3]));
  assert.equal(verifyPresent(p, { roundId, verify }).ok, true);
  assert.equal(decodePresent(p).role, 'settlement');
  const forged = signPresent({ roundId, role: 'settlement', nodePubkey: nodes[3].pubkey }, sign(nodes[4]));
  assert.match(verifyPresent(forged, { roundId, verify }).why, /not signed by the node it names/);
  assert.match(verifyPresent(p, { roundId: new Uint8Array(32), verify }).why, /another round/);
  assert.equal(seatingCloseMs({ startTimeMs: 1000000n }), 880000n);
});

test('the seated: the first min(7, present) present in score order - an offline drawn node is replaced by a reserve', () => {
  assert.deepEqual(seatedFrom({ drawn, present: drawn, slots: 7 }), drawn.slice(0, 7), 'all present: the first 7');
  const two = [drawn[1], drawn[4]];   // two drawn nodes offline
  const present = drawn.filter((k) => !two.includes(k));
  assert.deepEqual(seatedFrom({ drawn, present, slots: 7 }), [drawn[0], drawn[2], drawn[3], drawn[5], drawn[6], drawn[7], drawn[8]], 'reserves 8 and 9 seated');
  assert.equal(seatedFrom({ drawn, present: drawn.slice(0, 4), slots: 7 }).length, 4);
});

test('a certificate stands only with every seated node\'s signature, in score order, between the threshold and the seats', () => {
  const seated = drawn.slice(0, 7);
  assert.equal(verifySeating(cert(seated), check).ok, true);
  assert.match(verifySeating(cert(seated, seated.slice(0, 6)), check).why, /did not sign that seating/);
  assert.match(verifySeating(cert(drawn.slice(0, 4)), check).why, /fewer than the 5 a round needs: it opens no entries/);
  assert.match(verifySeating(cert(drawn.slice(0, 8)), check).why, /more than the round's 7 seats/);
  assert.match(verifySeating(cert([drawn[1], drawn[0], ...drawn.slice(2, 7)]), check).why, /not in score order/);
  const stranger = schnorr.getPublicKey(new Uint8Array(32).fill(99));
  assert.match(verifySeating(encodeSeatingCertificate({ roundId, role: 'game', seated: [...drawn.slice(0, 6), stranger], signatures: [] }), check).why, /which the draw did not draw/);
  assert.match(verifySeating(cert(seated), { ...check, role: 'settlement' }).why, /for game, not settlement/);
});

test('two seatings for one round and role: proof of equivocation by the nodes that signed both, when neither comes before the other', () => {
  const a = cert(drawn.slice(0, 5));
  const b = cert([drawn[0], drawn[1], drawn[2], drawn[3], drawn[7], drawn[8]]);
  const e = seatingEquivocation(a, b, check);
  assert.equal(e.ok, true);
  assert.equal(e.signers.length, 4, 'the four both seat signed both');
  const later = seatingEquivocation(cert(drawn.slice(0, 7)), b, check);
  assert.deepEqual([later.ok, later.signers, later.unnamed], [true, [], true], 'the seating of 6 comes before the seating of 7');
  assert.match(seatingEquivocation(a, a, check).why, /one seating twice/);
});

// NO RULE MAY EVER SLASH AN HONEST SEAT (kanban #738, RULED 2026-10-28, protocol 22). Nine drawn, seven seats. The honest seats 0,
// 2, 4 and 5 hold five PRESENTs at the close and sign S = {0, 1, 2, 4, 5}; the Byzantine B = 1 signs T = {0..6}, which does not come
// before S, so S can never stand and they move on to S' = T, each with B's signed T as its justification. Then B signs S as well:
// S and S' both complete, and they share 0, 1, 2, 4 and 5.
// From 22 every SEATING signature binds the hash of its justification (kanban #746): `sigBound` signs that way, `step` is a step
// citing the member's signature (a first one unless `j` is given) with the hash that signature binds.
const S = [0, 1, 2, 4, 5].map((i) => drawn[i]), T = drawn.slice(0, 7), B = drawn[1];
const nodeOf = (k) => nodes.find((n) => n.pubkey === k);
const sigOver = (seated, k) => signSeating({ roundId, role: 'game', seated }, sign(nodeOf(k)));
const sigBound = (seated, k, j = null) => signSeatingBound({ roundId, role: 'game', seated }, sign(nodeOf(k)), j);
const hashOf = (j) => justificationHash(j ? encodeJustification(j) : null);
const step = (of, seated, member, j = null) => ({ of, seated, member, signature: sigBound(seated, member, j), bound: hashOf(j) });
// a 22 certificate: every seated node also signs who it held a PRESENT of (here: the seated), and its SEATING signature binds the
// justification the certificate carries for it (none: the empty string's hash) unless `sigs` gives it
const cert22 = (seated, justifications = null, sigs = new Map()) => encodeSeatingCertificate({ roundId, role: 'game', seated, justifications,
  signatures: seated.map((k) => ({ nodePubkey: k, signature: sigs.get(k) || sigBound(seated, k, ((justifications || []).find((x) => x.nodePubkey === k) || {}).justification || null) })),
  seen: [{ present: seated, leftOut: [], signatures: seated.map((k) => ({ nodePubkey: k,
    signature: signSeen({ roundId, role: 'game', seating: seatingId({ roundId, role: 'game', seated }), present: seated, leftOut: [] }, sign(nodeOf(k))) })) }] });
const byB = sigBound(T, B);
const why = { of: S, seated: T, member: B, signature: byB, bound: justificationHash(null) };
const honestLeft = [0, 2, 4, 5].map((i) => drawn[i]);
const check22 = { ...check, listsPresent: true };

test('kanban #738, #6477 (protocol 22): B kills S with T and signs S too - T comes after S, so the pair names nobody', () => {
  const a = cert22(S), b = cert22(T, honestLeft.map((k) => ({ nodePubkey: k, justification: why })), new Map([[B, byB]]));
  assert.equal(verifySeating(a, check22).ok, true);
  const vb = verifySeating(b, check22);
  assert.equal(vb.ok, true, vb.why);
  for (const [x, y] of [[a, b], [b, a]]) {
    const e = seatingEquivocation(x, y, check22);
    assert.deepEqual([e.ok, e.signers, e.signedTwice, e.unnamed], [true, [], [], true], e.why);
    assert.deepEqual(e.excused.map(toHex).sort(), S.map(toHex).sort());
  }
  for (const [node, seated, justification] of [[B, T, null], [drawn[0], T, why]]) {
    const r = seatingSignedTwice(a, { node, seated, signature: sigBound(seated, node, justification), justification }, check22);
    assert.equal(r.ok, false); assert.match(r.why, /ordered/);
  }
});

test('kanban #738, #6477 (protocol 22): B kills S with a seating unordered with it - the step names B for S and that one, never the honest seats that left S', () => {
  const U = [0, 1, 2, 4, 6, 7].map((i) => drawn[i]);
  const byU = sigBound(U, B), left = { of: S, seated: U, member: B, signature: byU, bound: justificationHash(null) };
  const a = cert22(S), b = cert22(T, honestLeft.map((k) => ({ nodePubkey: k, justification: left })));
  const e = seatingEquivocation(a, b, check22);
  assert.deepEqual(e.signers.map(toHex), [toHex(B)], e.why);
  assert.deepEqual(e.excused.map(toHex).sort(), honestLeft.map(toHex).sort());
  assert.deepEqual(e.signedTwice.map((x) => [toHex(x.node), x.certificate, x.seated.map(toHex).join()]), [[toHex(B), 'a', U.map(toHex).join()]]);
  assert.equal(seatingSignedTwice(a, { node: B, seated: U, signature: byU }, check22).ok, true);
});

test('kanban #738 (protocol 22): a member whose own T was a second signature is excused by the justification its own signature binds - the chain ends at B', () => {
  // M = 2 left S for T because B signed T; H = 0 left S because M signed T, citing M's signature and the hash it binds
  const M = drawn[2], byM = sigBound(T, M, why);
  const viaM = { of: S, seated: T, member: M, signature: byM, bound: hashOf(why) };
  const ju = [{ nodePubkey: drawn[0], justification: viaM }, ...[2, 4, 5].map((i) => ({ nodePubkey: drawn[i], justification: why }))];
  const b = cert22(T, ju, new Map([[B, byB], [M, byM]]));
  assert.equal(verifySeating(b, check22).ok, true);
  const e = seatingEquivocation(cert22(S), b, check22);
  assert.deepEqual(e.signers, []);
  assert.ok(e.excused.some((k) => toHex(k) === toHex(M)));
  // M's justification is bound in its signature: a certificate that leaves it out does not stand
  const bare = cert22(T, [{ nodePubkey: drawn[0], justification: viaM }, ...[4, 5].map((i) => ({ nodePubkey: drawn[i], justification: why }))], new Map([[B, byB], [M, byM]]));
  assert.match(verifySeating(bare, check22).why, /does not verify with the justification it carries/);
  // and a member that signed T first, with no reason, is not named either when H cites it: T comes after S (#6477)
  const firstM = sigBound(T, M);
  const plain = cert22(T, [{ nodePubkey: drawn[0], justification: { ...viaM, signature: firstM, bound: hashOf(null) } }, ...[4, 5].map((i) => ({ nodePubkey: drawn[i], justification: why }))], new Map([[B, byB], [M, firstM]]));
  assert.deepEqual(seatingEquivocation(cert22(S), plain, check22).signers, []);
});

test('kanban #738 (protocol 22): a forged justification stands for nothing - not by a member of S, a T before S, a bad signature, an S\' not after S', () => {
  const stranger = drawn[8], H = drawn[0];
  const on = { roundId, role: 'game', drawn, slots: 7, verify, signer: H, onto: T };
  assert.equal(verifyJustification(why, on).ok, true);
  const T8 = [0, 1, 2, 3, 4, 5, 8].map((i) => drawn[i]);
  assert.match(verifyJustification(step(S, T8, stranger), on).why, /not in the seating it says can never stand/);
  const before = [0, 1, 2, 4].map((i) => drawn[i]);                 // fewer seated: it comes before S
  assert.match(verifyJustification(step(S, before, B), on).why, /comes before the seating left/);
  assert.match(verifyJustification({ ...why, signature: sigBound(T, drawn[3]) }, on).why, /signature is not/);
  assert.match(verifyJustification(why, { ...on, onto: [0, 1, 2, 4, 6].map((i) => drawn[i]) }).why, /does not come after/);
  assert.match(verifyJustification(step(S, T, H), on).why, /names the signer itself/);
  // below 22 a signature binds nothing: B's plain signature over T is no step
  assert.match(verifyJustification({ ...why, signature: sigOver(T, B) }, on).why, /signature is not/);
  // a certificate that carries a forged one does not stand
  const forged = cert22(T, [{ nodePubkey: H, justification: { ...why, signature: sigBound(T, drawn[3]) } }]);
  assert.match(verifySeating(forged, check22).why, /justification does not stand/);
  // the wire form round-trips: 32 bytes of the hash the member's signature binds after its signature, then the flags
  const bytes = encodeJustification(why);
  assert.deepEqual(encodeJustification(decodeJustification(bytes)), bytes);
  assert.equal(toHex(decodeJustification(bytes).bound), toHex(justificationHash(null)));
  assert.equal(bytes.length, 2 + 5 * 32 + 2 + 7 * 32 + 32 + 64 + 32 + 1);
  // the nested form is gone (kanban #746): a flag beyond bits 0 and 1 is refused (bit 1 is a silent step since kanban #1332)
  const flagged = Uint8Array.from(bytes); flagged[flagged.length - 1] = 4;
  assert.throws(() => decodeJustification(flagged), /flags are bits 0 and 1 alone/);
});

test('kanban #738: below protocol 22 nothing carries a justification - the certificate and its signatures are byte for byte as before', () => {
  const seated = drawn.slice(0, 7);
  const sigs = seated.map((k) => ({ nodePubkey: k, signature: sigOver(seated, k) }));
  assert.deepEqual(encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: sigs, justifications: [] }),
    encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: sigs }));
  assert.throws(() => encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: sigs, justifications: [{ nodePubkey: drawn[0], justification: why }] }), /only with who was present/);
  assert.equal(decodeSeatingCertificate(encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: sigs })).justifications, null);
  // kanban #746: below 22 a SEATING signature is over the seating id alone; one binding a hash does not stand there, and a plain one
  // does not stand in a 22 certificate
  const plain = encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: sigs });
  assert.equal(verifySeating(plain, { ...check, listsPresent: false }).ok, true);
  const boundSigs = seated.map((k) => ({ nodePubkey: k, signature: sigBound(seated, k) }));
  assert.match(verifySeating(encodeSeatingCertificate({ roundId, role: 'game', seated, signatures: boundSigs }), { ...check, listsPresent: false }).why, /signature on that seating does not verify/);
  assert.match(verifySeating(cert22(seated, null, new Map(sigs.map((x) => [x.nodePubkey, x.signature]))), check22).why, /does not verify with the justification it carries/);
  // the bound id is its own tag over the seating id and the hash: never the seating id
  const s = { roundId, role: 'game', seated };
  assert.notEqual(toHex(seatingSignedId(s, justificationHash(null))), toHex(seatingId(s)));
});

// A CHAIN OF DEPARTURES EXCUSES (kanban #744, RULED 2026-10-28). Honest M = 0 signs S5 = {0..4}, then S6 = {0..5} because the
// Byzantine B = 4 (in S5) signed S6, then S7 = {0..6} because N = 5 (in S6) signed S7. H = 1 cites M's S7 to leave S5. B signs S5
// as well: S5 and S7 both complete. M's reason for S7 is about S6, not S5 - but M left S5 for S6 with a reason too, so M is excused.
// From 22 each of M's signatures binds its justification (kanban #746): over S6 the step S5 -> S6, over S7 the step S6 -> S7 with
// its signature over S6 as the step before.
const S5 = drawn.slice(0, 5), S6 = drawn.slice(0, 6), S7 = drawn.slice(0, 7);
const [M744, H744, B744, N744] = [drawn[0], drawn[1], drawn[4], drawn[5]];
const mLeft5 = step(S5, S6, B744);
const mChain = { ...step(S6, S7, N744), prior: { signature: sigBound(S6, M744, mLeft5), justification: mLeft5 } };
const hViaM = step(S5, S7, M744, mChain);
const byB5 = [2, 3].map((i) => ({ nodePubkey: drawn[i], justification: step(S5, S6, B744) }));

test('kanban #744, #6477 (protocol 22): honest M on S5 -> S6 -> S7 and a Byzantine completing S5 - S5 comes before S7, nobody is named', () => {
  const a = cert22(S5);
  const b = cert22(S7, [{ nodePubkey: M744, justification: mChain }, { nodePubkey: H744, justification: hViaM }, ...byB5]);
  const vb = verifySeating(b, check22);
  assert.equal(vb.ok, true, vb.why);
  const e = seatingEquivocation(a, b, check22);
  assert.equal(e.ok, true, e.why);
  assert.deepEqual([e.signers, e.signedTwice, e.unnamed], [[], [], true]);
  for (const k of [M744, H744, drawn[2], drawn[3]]) assert.ok(e.excused.some((x) => toHex(x) === toHex(k)), `${toHex(k).slice(0, 8)} excused`);
  assert.deepEqual(e.doubleSigned, [], 'nobody signed one seating twice');
  // M's chain is bound in its signature over S7: a certificate that leaves it out does not stand
  const bare = cert22(S7, [{ nodePubkey: H744, justification: hViaM }, ...byB5], new Map([[M744, sigBound(S7, M744, mChain)]]));
  assert.match(verifySeating(bare, check22).why, /does not verify with the justification it carries/);
  const r = seatingSignedTwice(a, { node: M744, seated: S7, signature: sigBound(S7, M744, mChain), justification: mChain }, check22);
  assert.equal(r.ok, false); assert.match(r.why, /ordered/);
  // the chain rides on the wire with M's last signature
  const back = decodeJustification(encodeJustification(mChain));
  assert.deepEqual([back.of.length, back.prior.justification.of.length, toHex(back.prior.justification.member)], [6, 5, toHex(B744)]);
});

// S0 -> S1 -> ... of node 0, strictly increasing: {0, 8}, {0, 7}, ..., {0, 1}, {0, 1, 2}, {0, 1, 2, 3}; each step a member of the
// seating left (the other node) signing that seating with one node more
const ladder = [[0, 8], [0, 7], [0, 6], [0, 5], [0, 4], [0, 3], [0, 2], [0, 1], [0, 1, 2], [0, 1, 2, 3]].map((idx) => idx.map((i) => drawn[i]));
const rungStep = (i) => { const of = ladder[i], m = of[1];
  const extra = drawn.find((k) => !of.includes(k)), seated = drawn.filter((k) => of.includes(k) || k === extra);
  return step(of, seated, m); };
const chainOf = (n) => { let j = null; for (let i = 0; i < n; i++) j = { ...rungStep(i), ...(j ? { prior: { signature: sigBound(ladder[i], drawn[0], j), justification: j } } : {}) }; return j; };

test('kanban #744 (protocol 22): a justification carries at most 8 steps - one more is never encoded, read or counted', () => {
  const on = (n) => ({ roundId, role: 'game', drawn, slots: 7, verify, signer: drawn[0], onto: ladder[n] });
  const j7 = chainOf(7);
  assert.equal(verifyJustification(j7, on(7)).ok, true, 'seven stand');
  // the eighth step's signature binds the seven before it, the ninth's the eight
  const j8 = chainOf(8);
  assert.equal(verifyJustification(j8, on(8)).ok, true, 'eight stand');
  const j9 = chainOf(9);
  assert.match(verifyJustification(j9, on(9)).why, /at most 8 steps/);
  assert.throws(() => encodeJustification(j9), /at most 8 steps/);
  // nine on the wire: an outer step whose prior flag is set, ahead of the eight
  const outer = encodeJustification(rungStep(8)); outer[outer.length - 1] = 1;
  assert.throws(() => decodeJustification(Uint8Array.from([...outer, ...sigBound(ladder[8], drawn[0], j8), ...encodeJustification(j8)])), /at most 8 steps/);
});

test('kanban #744 (protocol 22): a forged step - signed by a non-member of the seating it leaves - breaks the chain, and M is named', () => {
  const U = [0, 1, 2, 3, 4, 6].map((i) => drawn[i]), stranger = drawn[6];   // 6 is not in S5
  const left = step(S5, U, stranger);
  const forged = { ...mChain, prior: { signature: sigBound(S6, M744, left), justification: left } };
  const on = { roundId, role: 'game', drawn, slots: 7, verify, signer: M744, onto: S7 };
  assert.match(verifyJustification(forged, on).why, /step before: the justification's member [0-9a-f]+ is not in the seating it says can never stand/);
  const a = cert22(S5);
  // a certificate carrying the forged one does not stand, so a forged chain never reaches a judge in one
  assert.match(verifySeating(cert22(S7, [{ nodePubkey: M744, justification: forged }]), check22).why, /justification does not stand/);
  // H cites M's signature over S7 binding the forged chain, and M also signed S7 binding none: two over one seating, M is named
  const b = cert22(S7, [{ nodePubkey: H744, justification: step(S5, S7, M744, forged) }, ...byB5], new Map([[M744, sigBound(S7, M744)]]));
  const e = seatingEquivocation(a, b, check22, [{ nodePubkey: M744, seated: S7, signature: sigBound(S7, M744, forged), justification: forged }]);
  assert.equal(e.ok, true, e.why);
  assert.deepEqual(e.signers.map(toHex), [toHex(M744)]);
});

// A JUSTIFICATION IS BOUND IN THE SIGNATURE IT EXCUSES (kanban #746, RULED 2026-10-28, option B). The #746 sequence on S = X and T:
// 1. B signs T first, with no reason: its signature binds the empty string's hash. 2. H = 0 leaves X and signs T bound to B's T.
// 3. B signs X too, and X completes. 4. B wants a chain X -> T.
test('kanban #746 (protocol 22): B signed T first, unjustified - a justification B attaches afterwards is no step (T comes after X: nobody named, #6477)', () => {
  const H = drawn[0];
  const a = cert22(S);                                                                   // X, completed with B's signature
  const b = cert22(T, honestLeft.map((k) => ({ nodePubkey: k, justification: why })), new Map([[B, byB]]));
  // what B would hang on its T: a step citing H's signature over T, a valid step on its own
  const hT = sigBound(T, H, why);
  const jB = { of: S, seated: T, member: H, signature: hT, bound: hashOf(why) };
  assert.equal(verifyJustification(jB, { roundId, role: 'game', drawn, slots: 7, verify, signer: B, onto: T }).ok, true, 'the step stands on its own');
  // presented beside B's signature over T, which binds the empty string's hash: not a step
  for (const presented of [[], [{ nodePubkey: B, seated: T, signature: byB, justification: jB }]]) {
    const e = seatingEquivocation(a, b, check22, presented);
    assert.equal(e.ok, true, e.why);
    assert.deepEqual(e.signers, []);
    assert.ok(e.excused.some((k) => toHex(k) === toHex(H)), 'H excused');
  }
  assert.match(seatingSignedTwice(a, { node: B, seated: T, signature: byB, justification: jB }, check22).why, /not the node's over the second seating, binding that justification/);
  // in a certificate: B's signature over T with jB attached does not verify, and the certificate does not stand
  const attached = cert22(T, [...honestLeft.map((k) => ({ nodePubkey: k, justification: why })), { nodePubkey: B, justification: jB }], new Map([[B, byB]]));
  assert.match(verifySeating(attached, check22).why, /seated node [0-9a-f]+'s signature on that seating does not verify with the justification it carries/);
});

test('kanban #746 (protocol 22): B re-signs T bound to H\'s T - two signatures over one seating, B named outright, H excused', () => {
  const H = drawn[0];
  const a = cert22(S);
  const hT = sigBound(T, H, why);
  const jB = { of: S, seated: T, member: H, signature: hT, bound: hashOf(why) };
  const byB2 = sigBound(T, B, jB);
  // the certificate of T with B's second signature over it and its justification: it stands - every signature binds what it carries
  const b = cert22(T, [...honestLeft.map((k) => ({ nodePubkey: k, justification: why })), { nodePubkey: B, justification: jB }], new Map([[B, byB2], [H, hT]]));
  const vb = verifySeating(b, check22);
  assert.equal(vb.ok, true, vb.why);
  // B's chain X -> T is valid on its own, but its first signature over T sits inside H's justification: two over one seating
  const e = seatingEquivocation(a, b, check22);
  assert.equal(e.ok, true, e.why);
  assert.deepEqual(e.signers.map(toHex), [toHex(B)], 'B named');
  assert.ok(!e.excused.some((k) => toHex(k) === toHex(B)), 'with no excuse');
  assert.ok(e.excused.some((k) => toHex(k) === toHex(H)), 'H excused');
  assert.equal(e.doubleSigned.length, 1);
  assert.deepEqual([toHex(e.doubleSigned[0].node), e.doubleSigned[0].seated.map(toHex).join()], [toHex(B), T.map(toHex).join()]);
  assert.deepEqual(e.doubleSigned[0].signatures.map((x) => toHex(x.justificationHash)).sort(), [toHex(justificationHash(null)), toHex(hashOf(jB))].sort());
  // and each of the two proves it on its own against the certificate of T
  const r = seatingSignedTwice(b, { node: B, seated: T, signature: byB }, check22);
  assert.deepEqual([r.ok, r.double], [true, true], r.why);
  // against the certificate of T holding B's first signature: its second, bound to jB, proves it; the same hash again does not
  const clean = cert22(T, honestLeft.map((k) => ({ nodePubkey: k, justification: why })), new Map([[B, byB]]));
  const r2 = seatingSignedTwice(clean, { node: B, seated: T, signature: byB2, justification: jB }, check22);
  assert.deepEqual([r2.ok, r2.double], [true, true], r2.why);
  assert.match(seatingSignedTwice(clean, { node: B, seated: T, signature: sigBound(T, B) }, check22).why, /signed once/);
});

test('kanban #746 (protocol 22): two signatures by one member over one seating name it, with no excuse - even an otherwise valid chain', () => {
  // M of the #744 run, chain S5 -> S6 -> S7 and excused by it - but it also signed S7 a second time with no justification
  const a = cert22(S5);
  const b = cert22(S7, [{ nodePubkey: M744, justification: mChain }, { nodePubkey: H744, justification: hViaM }, ...byB5]);
  const second = sigBound(S7, M744);
  const e = seatingEquivocation(a, b, check22, [{ nodePubkey: M744, seated: S7, signature: second }]);
  assert.equal(e.ok, true, e.why);
  assert.deepEqual(e.signers.map(toHex), [toHex(M744)], 'M named; B signed two ordered seatings (#6477)');
  assert.ok(!e.excused.some((k) => toHex(k) === toHex(M744)), 'its chain does not excuse it');
  assert.deepEqual(e.doubleSigned.map((d) => toHex(d.node)), [toHex(M744)]);
  const r = seatingSignedTwice(b, { node: M744, seated: S7, signature: second }, check22);
  assert.deepEqual([r.ok, r.double], [true, true], r.why);
  // the same signature again (the same hash) is one signature, not two
  const once = seatingEquivocation(a, b, check22, [{ nodePubkey: M744, seated: S7, signature: sigBound(S7, M744, mChain), justification: mChain }]);
  assert.deepEqual(once.signers, []);
  assert.deepEqual(once.doubleSigned, []);
  // below 22 nothing is signed twice over one seating: the certified seating is no second one
  const seated = drawn.slice(0, 7);
  assert.match(seatingSignedTwice(cert(seated), { node: drawn[0], seated, signature: sigOver(seated, drawn[0]) }, check).why, /not a second one/);
});

// WHO IS NAMED (kanban #6477, RULED 2026-12-23): a key with two signatures on two seatings of one round that are not ordered by the #738 order and are not
// joined by a justified step. A silent step carries the signer's own SEEN of the seating it left, the silent member in it.
const at = (...idx) => idx.map((i) => drawn[i]);
const silent = (of, k, member) => ({ silent: true, of, present: drawn, leftOut: [], member,
  signature: signSeen({ roundId, role: 'game', seating: seatingId({ roundId, role: 'game', seated: of }), present: drawn, leftOut: [] }, sign(nodeOf(k))) });
const hexes = (keys) => keys.map(toHex).sort();
const named = (a, b) => { const e = seatingEquivocation(a, b, check22); assert.equal(e.ok, true, e.why); return hexes(e.signers); };

test('kanban #6477: six sign S then S2 by the silent step, X completes S late - nobody is named, with a reserve and without', () => {
  const S = at(0, 1, 2, 3, 4, 5, 6), X = drawn[3];
  for (const S2 of [at(0, 1, 2, 4, 5, 6, 7), at(0, 1, 2, 4, 5, 6)]) {
    const moved = S2.filter((k) => S.includes(k));
    const late = cert22(S), past = cert22(S2, moved.map((k) => ({ nodePubkey: k, justification: silent(S, k, X) })));
    assert.equal(verifySeating(past, check22).ok, true, verifySeating(past, check22).why);
    for (const [a, b] of [[late, past], [past, late]]) {
      const e = seatingEquivocation(a, b, check22);
      assert.deepEqual([e.signers, e.unnamed, e.signedTwice], [[], true, []], `seating of ${S2.length}`);
      assert.deepEqual(hexes(e.excused), hexes(moved));
    }
    for (const k of moved) assert.equal(seatingSignedTwice(late, { node: k, seated: S2, signature: sigBound(S2, k, silent(S, k, X)), justification: silent(S, k, X) }, check22).ok, false);
    const rank = new Map(drawn.map((k, i) => [toHex(k), i])), later = (a, b) => seatingLater(rank, decodeSeatingCertificate(a), decodeSeatingCertificate(b));
    assert.deepEqual([later(past, late), later(late, past)], [true, false]);
    if (!S2.includes(drawn[7])) continue;
    const forged = cert22(S, [{ nodePubkey: drawn[0], justification: silent(S2, drawn[0], drawn[7]) }]);   // one step back does not outweigh the six
    assert.deepEqual([later(past, forged), later(forged, past)], [true, false]);
  }
});

// WHICH STANDS: E comes before L in the draw's order, neither is a part of the other, and they share 0, 1, 2, 5 and 8
const rank22 = new Map(drawn.map((k, i) => [toHex(k), i])), E = at(0, 1, 2, 4, 5, 7, 8), L = at(0, 1, 2, 3, 5, 6, 8);
const copyOf = (seated, who = [], from = null, member = null) => decodeSeatingCertificate(cert22(seated, who.length ? at(...who).map((k) => ({ nodePubkey: k, justification: silent(from, k, member) })) : null));
const lowerOf = (a, b) => (toHex(seatingId(a)) < toHex(seatingId(b)) ? a : b);
/** The seating that stands among `held`, asked in both orders, which must agree; a pair is asked by seatingLater as well. */
const standing = (...held) => {
  const s = seatingStanding(rank22, held);
  assert.deepEqual(seatingStanding(rank22, [...held].reverse()).seated, s.seated);
  for (const x of held) for (const y of held) if (hexes(x.seated).join() !== hexes(y.seated).join()) assert.notEqual(seatingLater(rank22, x, y, held), seatingLater(rank22, y, x, held), 'exactly one of two is the later');
  return hexes(s.seated);
};

test('kanban #6477: the steps decide by more than half of the shared members, over every copy held; one member\'s decides nothing', () => {
  const e = (...who) => copyOf(E, who, L, drawn[3]), l = (...who) => copyOf(L, who, E, drawn[4]);
  assert.deepEqual(standing(e(), l()), hexes(L), 'no step: the draw\'s order');
  assert.deepEqual(standing(e(0), l()), hexes(L), 'a lone step');
  assert.deepEqual(standing(e(0, 1), l()), hexes(L), 'two of five');
  assert.deepEqual(standing(e(0, 1, 2), l()), hexes(E), 'three of five');
  assert.deepEqual(standing(e(0, 1), e(2), l()), hexes(E), 'the same three in two copies');
  assert.deepEqual(standing(e(0, 1), e(1), l()), hexes(L), 'a member counts once');
  assert.deepEqual(standing(e(1, 2, 5, 8), l(0, 1, 2, 5)), hexes(L), 'four each way: the draw\'s order');
  assert.deepEqual([seatingMoved(e(0, 1, 2), l()), seatingMoved(l(), e(0, 1, 2)), seatingMoved(e(1, 2, 5), l(0, 1, 2))], [1, -1, 0]);
});

test('kanban #6477: a part of the other, or a pair the draw does not order - the lower list hash, unless the members stepped', () => {
  const S = at(0, 1, 2, 3, 4, 5, 6), S2 = at(0, 1, 2, 4, 5, 6), want = hexes(lowerOf(copyOf(S), copyOf(S2)).seated);
  assert.deepEqual([standing(copyOf(S), copyOf(S2)), standing(copyOf(S), copyOf(S2, [0], S, drawn[3]))], [want, want]);
  assert.deepEqual(standing(copyOf(S), copyOf(S2, [0, 1, 2, 4], S, drawn[3])), hexes(S2));
  const a = copyOf(at(0, 1, 2, 3, 6)), b = copyOf(at(0, 1, 2, 4, 5));
  assert.deepEqual(standing(a, b), hexes(lowerOf(a, b).seated));
});

test('kanban #6477: a role of two seats - the one member both seatings share does not decide alone', () => {
  const a = copyOf(at(0, 1)), b = copyOf(at(0, 2), [0], at(0, 1), drawn[1]);
  assert.equal(seatingMoved(b, a), 0);
  assert.deepEqual(standing(a, b), hexes(a.seated), 'a comes after b in the draw\'s order');
});

test('kanban #6477: one certificate carries every step to its seating, and stands; a copy that says nothing new is told', () => {
  const l = copyOf(L), copies = [copyOf(E, [0], L, drawn[3]), copyOf(E), copyOf(E, [1, 2], L, drawn[3])], held = [l, ...copies];
  const kept = seatingCopies(copies, held);
  assert.equal(kept.length, 1);
  const v = verifySeating(encodeSeatingCertificate(kept[0]), check22);
  assert.equal(v.ok, true, v.why);
  assert.deepEqual(hexes(v.seating.justifications.map((x) => x.nodePubkey)), hexes(at(0, 1, 2)));
  assert.deepEqual(standing(l, ...kept), standing(...held));
  assert.deepEqual([copies[0], copyOf(E), l].map((c) => seatingBrings(c, [l, ...kept])), [0, 0, 0]);
  assert.deepEqual([seatingBrings(copyOf(E, [5], L, drawn[3]), [l, ...kept]), seatingBrings(copyOf(E), [l]), seatingBrings(copies[0], [copyOf(E)])], [2, 2, 1], 'a step, a seating, and a step from a seating nobody holds');
});

test('kanban #6477: a step from a seating not held is kept and counts once that one comes; of a member that signs one seating over and over a few are kept', () => {
  const l = copyOf(L), first = seatingCopies([copyOf(E, [0], L, drawn[3]), copyOf(E, [1, 2], L, drawn[3])], [copyOf(E)]);
  assert.equal(first.length, 1);
  assert.deepEqual(standing(...first, l), hexes(E));
  // member 0 signs E again and again, each time bound to a step from another list
  const froms = [at(0, 1, 2, 3, 4), at(0, 1, 2, 3, 5), at(0, 1, 2, 3, 6), at(0, 1, 2, 3, 7), at(0, 1, 2, 3, 8), at(0, 1, 3, 4, 5)];
  const many = froms.map((from) => copyOf(E, [0], from, drawn[3])), kept = seatingCopies([...first, ...many], first);
  assert.equal(kept.length, SEATING_SIGNATURES_MOST);
  for (const c of kept) { const v = verifySeating(encodeSeatingCertificate(c), check22); assert.equal(v.ok, true, v.why); }
  assert.deepEqual([seatingBrings(copyOf(E, [0], at(0, 1, 3, 4, 6), drawn[3]), kept), seatingBrings(copyOf(E, [4], at(0, 1, 3, 4, 6), drawn[3]), kept)], [0, 1], 'member 0 is told no more, member 4 is');
  const all = seatingCopies([...kept, ...first], [...kept, l]);
  assert.deepEqual([all.length, seatingProofs([l, ...all]).length, standing(l, ...all)], [SEATING_SIGNATURES_MOST, 2, hexes(E)], 'the step from L is in the first, and only that one is handed on');
});

test('kanban #6477: a certificate\'s length is counted as it is written, and its round and role are read without the rest', () => {
  const all = at(0, 1, 2, 3, 4, 5, 6), step = silent(E, drawn[0], drawn[4]), chain = { ...step, prior: { signature: new Uint8Array(64), justification: { of: L, seated: E, member: drawn[1], signature: new Uint8Array(64), bound: new Uint8Array(32) } } };
  const c = decodeSeatingCertificate(cert22(all)), why = [{ nodePubkey: drawn[0], justification: chain }, { nodePubkey: drawn[1], justification: { ...step, leftOut: [new Uint8Array(32)] } }];
  const presigs = [0, 1].map((vout) => ({ nodePubkey: drawn[0], txid: new Uint8Array(32), vout, signature: new Uint8Array(65) }));
  for (const x of [decodeSeatingCertificate(cert(all)), c, { ...c, justifications: why }, { ...c, presigs }, { ...c, justifications: why, presigs }]) {
    const bytes = encodeSeatingCertificate(x);
    assert.equal(seatingBytes(x), bytes.length);
    assert.deepEqual(seatingNamed(bytes), { roundId, role: 'game' });
  }
  assert.throws(() => seatingNamed(new Uint8Array(40)), /not a SEATING/);
});

/** `list` that counts each key read from it. */
const countedList = (list, seen) => new Proxy(list, { get: (t, k) => { if (typeof k === 'string' && /^\d+$/.test(k)) seen.n++; return Reflect.get(t, k); } });

test('kanban #6477: a copy not checked yet is compared at a cost its padding does not raise', () => {
  const l = copyOf(L), e = copyOf(E), step = copyOf(E, [1], L, drawn[3]), read = { n: 0 };
  const padded = { ...step, signatures: [...step.signatures, ...Array.from({ length: 5000 }, () => step.signatures[1])] };
  const from = (of) => ({ ...padded, justifications: [{ ...step.justifications[0], justification: { ...step.justifications[0].justification, of: countedList(of, read) } }] });
  assert.deepEqual([seatingBrings(from(Array.from({ length: 16000 }, () => drawn[0])), [l, e]), read.n], [0, 0], 'a step from a seating of thousands is not read');
  assert.equal(seatingBrings(from(L), [e]), 1);
  const once = read.n;
  read.n = 0;
  assert.equal(seatingBrings({ ...from(L), signatures: step.signatures }, [e]), 1);
  assert.equal(read.n, once, 'five thousand signatures of one key cost what one does');
  assert.ok(once <= 4 * L.length, `${once} reads of a list of ${L.length}`);
  assert.equal(seatingBrings({ ...step, justifications: Array.from({ length: 8 }, () => step.justifications[0]) }, [l, e]), 0, 'more justifications than seats');
  read.n = 0;
  assert.equal(listsOfRound([{ present: countedList([drawn[0], new Uint8Array(32), ...Array.from({ length: 16000 }, () => drawn[1])], read), leftOut: [] }], new Set(drawn.map(toHex)), new Set()), false);
  assert.equal(read.n, 2, 'it ends at the first key of no node');
});

test('kanban #6477: certificates made under a limit keep every step, and none passes it', () => {
  const l = copyOf(L), copies = [0, 1, 2, 5].map((i) => copyOf(E, [i], L, drawn[3])), held = [l, ...copies], most = seatingBytes(copies[0]) + 40;
  const kept = seatingCopies(copies, held, (c) => seatingBytes(c) <= most);
  assert.equal(kept.length, 4);
  for (const c of kept) { assert.ok(seatingBytes(c) <= most); assert.equal(verifySeating(encodeSeatingCertificate(c), check22).ok, true); }
  assert.deepEqual(hexes(kept.flatMap((c) => c.justifications.map((x) => x.nodePubkey))), hexes(at(0, 1, 2, 5)));
  assert.deepEqual(standing(...kept, l), hexes(E));
});

test('kanban #6477: two seatings neither of which comes before the other, signed with no justification, name who signed both', () => {
  const a = at(0, 1, 2, 3, 4), b = at(0, 1, 2, 3, 5, 6);
  assert.deepEqual(named(cert22(a), cert22(b)), hexes(at(0, 1, 2, 3)));
  assert.equal(seatingSignedTwice(cert22(a), { node: drawn[0], seated: b, signature: sigBound(b, drawn[0]) }, check22).ok, true);
});

test('kanban #6477: a #4891 switch names nobody - two first signatures, the leading list after or before the own one in the #738 order', () => {
  for (const [own, leading] of [[at(0, 1, 2, 3, 4, 5, 7), at(0, 1, 2, 3, 4, 5, 6)], [at(0, 1, 2, 3, 4, 5, 6), at(0, 1, 2, 3, 4, 5)]]) {
    assert.deepEqual(named(cert22(own), cert22(leading)), []);
    const r = seatingSignedTwice(cert22(own), { node: drawn[4], seated: leading, signature: sigBound(leading, drawn[4]) }, check22);
    assert.equal(r.ok, false); assert.match(r.why, /ordered/);
  }
});

test('kanban #6477: a silent step joins the two seatings whatever their order, and so does a step back to a seating signed before (#5860)', () => {
  const S = at(0, 1, 2, 3, 5, 6), onto = at(0, 1, 2, 3, 4), other = at(1, 2, 3, 4, 5, 6, 7), M = drawn[1];
  // S -> onto past member 5: neither comes before the other in the draw's order
  const past = silent(S, M, drawn[5]);
  assert.equal(seatingSignedTwice(cert22(S), { node: M, seated: onto, signature: sigBound(onto, M, past), justification: past }, check22).ok, false);
  // M went from S to onto, back to S (no new signature), and from S to `other` past member 0: onto and `other` are joined through S
  const again = silent(S, M, drawn[0]);
  const held = cert22(onto, [{ nodePubkey: M, justification: past }]);
  assert.equal(seatingSignedTwice(held, { node: M, seated: other, signature: sigBound(other, M, again), justification: again }, check22).ok, false);
  assert.equal(seatingSignedTwice(cert22(onto), { node: M, seated: other, signature: sigBound(other, M) }, check22).ok, true, 'the same two with no step');
  const both = (k) => ({ nodePubkey: k, justification: silent(S, k, drawn[5]) });
  assert.deepEqual([named(cert22(S), cert22(onto, onto.filter((k) => S.includes(k)).map(both))), named(cert22(S), cert22(onto))], [[], hexes(S.filter((k) => onto.includes(k)))], 'the two certificates, with the step and without');
  // a silent step on another node's SEEN does not stand, and joins nothing
  const forged = { ...past, signature: silent(S, drawn[2], drawn[5]).signature };
  assert.equal(seatingSignedTwice(cert22(S), { node: M, seated: onto, signature: sigBound(onto, M, forged), justification: forged }, check22).ok, true);
});

test('kanban #6617: the lists of a SEEN name nodes of the round, each once - those of a certificate\'s groups and of every silent step it carries', () => {
  const [a, b, gone, none] = ['aa', 'bb', 'cc', 'dd'].map((x) => x.repeat(32));
  const ok = (present, leftOut) => listsOfRound([{ present: [a], leftOut: [] }, { present, leftOut }], new Set([a, b]), new Set([gone]));
  assert.deepEqual([ok([a, b, gone], [gone]), ok([a, none], []), ok([a], [none]), ok([a], [b]), ok([a, a], []), ok([], [gone, gone])], [true, false, false, false, false, false]);
  const step = (tag, prior) => ({ silent: true, present: [tag], leftOut: [], ...(prior ? { prior: { justification: prior } } : {}) });
  const lists = certificateLists({ seen: [{ present: [a], leftOut: [] }], justifications: [{ justification: step(b, step(gone, { seated: [] })) }] });
  assert.deepEqual(lists.map((l) => l.present[0]), [a, b, gone]);
});
