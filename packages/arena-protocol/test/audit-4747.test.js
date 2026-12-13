// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4747 (audit wf20 c1 collusion/custody 2): IN A HALT, TWO COLLUDING GUARDIANS (below f + 1 = 3 of 7) GET AN HONEST GUARDIAN THAT ANSWERED SLASHED.
//
// §23A.5 as ruled on kanban #1289 / built by #1319: every live guardian signs its own view (the peers it sees in P2P consensus); "every seated
// guardian outside the largest mutually attesting subset of the signers is ABANDONED", and "a guardian that answered through the halt is not
// slashed". largestMutualSubsets takes the largest clique, and a clique needs EVERY member to name every other. So two colluding guardians who
// are live in P2P and simply leave one honest live guardian V2 out of their signed peers_seen form, with the other honest live guardian V1, a
// clique {C1, C2, V1} of 3 - larger than any clique that holds V2 ({V1, V2}, 2). V2 signed, was seen by V1 and by both colluders in fact, and
// is named ABANDONED: haltAbandonedSlashStands slashes its bond into the liquidation escrow. With only V1 live beside them, they drop V1 the
// same way ({C1, C2} beats {V1}). One colluder alone cannot do it (the tie rule spares both sides); two can - an unjust slash at no cost to them.
//
// The safe behaviour: a guardian that signed its view in the halt window and is named back by an honest member of the spared subset (here V1,
// whom the colluders themselves name) is not ABANDONED on the word of guardians that merely leave it out of their own views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../src/hash.js';
import { signHaltObservation, signGuardianHaltObservation, haltProof } from '../src/halt-proof.js';

const key = (s) => { const secret = taggedHash('TEST/wf20c1', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const seats = Array.from({ length: 9 }, (_, i) => key(`seat${i}`));
const peer = (i) => Uint8Array.from([2, ...taggedHash('TEST/wf20c1-peer', Uint8Array.of(i))]);
const federationId = taggedHash('TEST/wf20c1-fed', Uint8Array.of(1));
const N = 7;                                             // 5 of 7: f = 2
const nodes = Array.from({ length: N }, (_, i) => key(`node${i}`));
const record = { federationId, guardians: nodes.map((n, i) => ({ peerKey: peer(i), nodePubkey: n.pub })) };
// five census seats prove the halt at session 41 (three guardians, 4, 5 and 6, went down: 4 of 7 left, below the threshold of 5)
const seatObs = seats.slice(0, 5).map((s, i) => signHaltObservation({ federationId, session: 41, firstHeight: 340 + i, height: 351 + i,
  answering: [0, 1, 2, 3].map(peer), observer: s.pub }, (h) => schnorr.sign(h, s.secret)));
const view = (i, seen) => signGuardianHaltObservation({ federationId, session: 41, firstHeight: 341, height: 352,
  peersSeen: seen.map(peer), guardian: peer(i) }, (h) => schnorr.sign(h, nodes[i].secret));
const proof = (guardianObservations) => haltProof(seatObs, { record, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, verify, guardianObservations });
const names = (keys) => keys.map((k) => [...Array(N).keys()].find((i) => toHex(peer(i)) === toHex(k))).sort();

test('two colluding guardians that leave a live honest guardian out of their views do not get it slashed in a halt', () => {
  // C1 = 0, C2 = 1 collude; V1 = 2, V2 = 3 are honest and live; 4, 5, 6 are down. All four live ones really are in P2P with each other.
  const honestly = proof([view(0, [1, 2, 3]), view(1, [0, 2, 3]), view(2, [0, 1, 3]), view(3, [0, 1, 2])]);
  assert.deepEqual(names(honestly.abandoned), [4, 5, 6], 'baseline: the four live guardians are spared');

  // the colluders sign their views without V2; V1 and V2 sign what they see (everyone live)
  const p = proof([view(0, [1, 2]), view(1, [0, 2]), view(2, [0, 1, 3]), view(3, [0, 1, 2])]);
  console.log(`  MEASURED #4747 four live: answered ${JSON.stringify(names(p.answered))} abandoned ${JSON.stringify(names(p.abandoned))}`);
  assert.equal(p.ok, true, p.why);
  assert.equal(p.largestSubset, 3);
  assert.deepEqual(names(p.abandoned), [4, 5, 6], 'V2 signed through the halt and V1 names it back: not ABANDONED on the colluders\' omission');
  // and they cannot pick the other honest guardian instead: leaving V1 out spares V1 the same way (V2 names it back)
  const p2 = proof([view(0, [1, 3]), view(1, [0, 3]), view(2, [0, 1, 3]), view(3, [0, 1, 2])]);
  assert.deepEqual(names(p2.abandoned), [4, 5, 6]);
});

test('#4747 the one-hop rule still slashes stubs: one-sided claims and guardians named back by no spared signer are ABANDONED', () => {
  // a P2P-blocked stub (4) signs a view naming everyone; nobody names it back
  const s = proof([view(0, [1, 2, 3]), view(1, [0, 2, 3]), view(2, [0, 1, 3]), view(3, [0, 1, 2]), view(4, [0, 1, 2, 3])]);
  assert.deepEqual(names(s.abandoned), [4, 5, 6]);
  // a pair outside the clique that only name each other is no hop from a spared signer: slashed (a chain does not grow from them)
  const c = proof([view(0, [1, 2]), view(1, [0, 2]), view(2, [0, 1, 3]), view(3, [2, 4]), view(4, [3])]);
  assert.deepEqual(names(c.answered), [0, 1, 2, 3], 'g3 is named back by spared g2');
  assert.deepEqual(names(c.abandoned), [4, 5, 6], 'g4 is named back only by g3, which is spared by a hop itself: no chain');
  // residual (§23A.5): with V1 the only honest guardian live beside them, the colluders naming only each other leave V1 one-sided, and a
  // one-sided view cannot be told from a liar's ('mutual means both ways', #1319) - it stays ABANDONED until the spec rules otherwise
  const q = proof([view(0, [1]), view(1, [0]), view(2, [0, 1])]);
  assert.deepEqual(names(q.answered), [0, 1]);
});
