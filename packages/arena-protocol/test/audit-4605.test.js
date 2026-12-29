// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4605 (audit wf20 d0-collusion-halt 1): the filer of a HaltAbandonedProof chooses which guardians' own halt observations go into it. WHO is slashed is read
// only from those (kanban #1289), and the checker (haltAbandonedSlashStands, federation-records.js haltAbandonedVerdict -> census-key holders'
// judgeProofBytes) weighs only what the filer packed. One filing seat that leaves out the live guardians' signed observations gets every
// guardian of a halted (or merely idle) federation slashed - the ones that signed through the halt too.
// SAFE BEHAVIOUR: a guardian that signed its own halt observation (held by the checker) is never judged ABANDONED because a filer dropped it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash } from '../src/hash.js';
import { signHaltObservation, signGuardianHaltObservation } from '../src/halt-proof.js';
import { BOND_TEMPLATE_V3 } from '../src/bond-script.js';
import { encodeHaltAbandonedProof, decodeHaltAbandonedProof, haltAbandonedSlashStands } from '../src/halt-abandoned-slash.js';

const key = (s) => { const secret = taggedHash('TEST/wf20h1', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const seats = Array.from({ length: 7 }, (_, i) => key(`seat${i}`));
const guardians = Array.from({ length: 7 }, (_, i) => key(`g${i}`));
const federationId = taggedHash('TEST/wf20h1fed', Uint8Array.of(1));
const peer = (i) => Uint8Array.from([2, ...taggedHash('TEST/wf20h1peer', Uint8Array.of(i))]);
const record = { federationId, nominal: 7, threshold: 5, guardians: guardians.map((g, i) => ({ peerKey: peer(i), nodePubkey: g.pub })), gone: [] };
// the seven honest census seats observe the federation's session stand at 28 from 909 (public: GET /halt-observations)
const observations = seats.map((s, i) => signHaltObservation({ federationId, session: 28, firstHeight: 909, height: 921 + i, answering: [], observer: s.pub }, (h) => schnorr.sign(h, s.secret)));
// guardians 0..3 still run, see each other and sign their own observation; 4..6 are gone
const live = [0, 1, 2, 3];
const guardianObservations = live.map((i) => signGuardianHaltObservation({ federationId, session: 28, firstHeight: 909, height: 925, peersSeen: live.map(peer), guardian: peer(i) },
  (h) => schnorr.sign(h, guardians[i].secret)));
const txidOf = (i) => taggedHash('TEST/wf20h1bond', Uint8Array.of(i));
const bonds = guardians.map((g, i) => ({ pubkey: g.pub, txid: txidOf(i), vout: 0, height: 300, bondSats: 500000n, advert: { bondScriptTemplateVersion: BOND_TEMPLATE_V3 } }));
const proofFor = (i, gObs) => encodeHaltAbandonedProof({ federationId, nodePubkey: guardians[i].pub, txid: txidOf(i), vout: 0, record: Uint8Array.of(1), observations, guardianObservations: gObs });
// the checker passes what it holds itself as well (a fixed checker would read its own kept guardian observations)
const judge = (bytes) => haltAbandonedSlashStands({ record, proof: decodeHaltAbandonedProof(bytes), verify, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, bonds, from: 0,
  guardianObservations });

test('wf20-h1: a filer that leaves the live guardians\' own halt observations out of a HaltAbandonedProof must not get them slashed', () => {
  const honest = live.map((i) => judge(proofFor(i, guardianObservations)).verdict);
  const stripped = live.map((i) => judge(proofFor(i, [])));
  console.log('  MEASURED wf20-h1:', JSON.stringify({ honestProofVerdicts: honest, strippedProofVerdicts: stripped.map((g) => g.verdict), why: stripped[0].why,
    abandonedByStripped: stripped[0].halt && stripped[0].halt.abandoned.length, slashedSats: stripped.filter((g) => g.verdict).reduce((a, g) => a + g.output.sats, 0n).toString() }));
  assert.deepEqual(honest, [false, false, false, false], 'with their observations the live guardians are spared');
  assert.deepEqual(stripped.map((g) => g.verdict), [false, false, false, false],
    'a guardian that signed its own halt observation is slashed only because the filer left that signature out of the proof');
});

test('kanban #4605: a checker that holds no guardian observations of its own still weighs the proof\'s (an honest proof is unchanged)', () => {
  const plain = (bytes) => haltAbandonedSlashStands({ record, proof: decodeHaltAbandonedProof(bytes), verify, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, bonds, from: 0 });
  assert.deepEqual(live.map((i) => plain(proofFor(i, guardianObservations)).verdict), [false, false, false, false]);
  assert.deepEqual([4, 5, 6].map((i) => plain(proofFor(i, guardianObservations)).verdict), [true, true, true]);
  // the gone guardians stay slashable when the checker merges its own observations in
  assert.deepEqual([4, 5, 6].map((i) => judge(proofFor(i, [])).verdict), [true, true, true]);
});

// kanban #6725: the checker's own observations are read with a count of their own, and the proof's list is bounded before any signature
test('#6725 two junk copies per guardian in the filer\'s proof do not use up the checker\'s own observations: the live guardians are still spared', () => {
  const junk = guardianObservations.flatMap((o) => [0, 1].map(() => ({ ...o, signature: new Uint8Array(64) })));
  assert.deepEqual(live.map((i) => judge(proofFor(i, junk)).verdict), [false, false, false, false]);
});

test('#6725 an abandonment proof with more observations than the seats and guardians sign is refused before any signature is checked', () => {
  let checks = 0;
  const counted = (p) => haltAbandonedSlashStands({ record, proof: p, verify: (s, m, k) => { checks++; return verify(s, m, k); }, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, bonds, from: 0, guardianObservations });
  for (const more of [{ observations: Array.from({ length: 2 * seats.length + 9 }, () => observations[0]) }, { guardianObservations: Array.from({ length: 2 * guardians.length + 9 }, () => guardianObservations[0]) }]) {
    const v = counted({ ...decodeHaltAbandonedProof(proofFor(5, guardianObservations)), ...more });
    assert.deepEqual([v.verdict, v.why, checks], [false, 'more halt observations than the census seats and the guardians sign', 0]);
  }
});
