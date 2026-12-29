// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1269 (§5A.3 offence row, RULED #1262): "Signing a spent-set or issued-set copy naming a session above the halt's bound" - the copy and the halt proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../src/hash.js';
import { signHaltObservation, haltProof } from '../src/halt-proof.js';
import { signSpentSet } from '../src/spent-set.js';
import { BOND_TEMPLATE_V3 } from '../src/bond-script.js';
import { encodeBoundProof, decodeBoundProof, boundSlashStands, boundProofId, isBoundProof } from '../src/bound-slash.js';

const key = (s) => { const secret = taggedHash('TEST/bound1269', new TextEncoder().encode(s)); return { secret, pub: schnorr.getPublicKey(secret) }; };
const verify = (sig, msg, pub) => { try { return schnorr.verify(sig, msg, pub); } catch { return false; } };
const seats = Array.from({ length: 9 }, (_, i) => key(`seat${i}`));
const guardians = Array.from({ length: 7 }, (_, i) => key(`g${i}`));
const federationId = taggedHash('TEST/fed1269', Uint8Array.of(1));
const peer = (i) => Uint8Array.from([2, ...taggedHash('TEST/peer1269', Uint8Array.of(i))]);
const record = { federationId, nominal: 7, threshold: 5, guardians: guardians.map((g, i) => ({ peerKey: peer(i), nodePubkey: g.pub })), gone: [] };
// five seats observe the halt at session 41 (bound 42)
const observations = seats.slice(0, 5).map((s, i) => signHaltObservation({ federationId, session: 41, firstHeight: 340 + i, height: 351 + i, answering: [], observer: s.pub }, (h) => schnorr.sign(h, s.secret)));
const bondTxid = taggedHash('TEST/bond1269', Uint8Array.of(0));
const bonds = [{ pubkey: guardians[3].pub, txid: bondTxid, vout: 0, height: 100, bondSats: 500000n, advert: { bondScriptTemplateVersion: BOND_TEMPLATE_V3 } }];
const copyAt = (session, g = guardians[3]) => signSpentSet({ federationId, session, nonces: [], signer: g.pub }, (h) => schnorr.sign(h, g.secret));
const proofOf = (copy, accused = guardians[3]) => decodeBoundProof(encodeBoundProof({ federationId, nodePubkey: accused.pub, txid: bondTxid, vout: 0, record: Uint8Array.of(1), copy, observations }));
const judge = (p) => boundSlashStands({ record, proof: p, verify, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, bonds, atHeight: 500 });

test('#1269 a guardian\'s spent-set copy above the halt\'s bound is slashed from its own bond; one within the bound, or another\'s copy, is not', () => {
  const bytes = encodeBoundProof({ federationId, nodePubkey: guardians[3].pub, txid: bondTxid, vout: 0, record: Uint8Array.of(1), copy: copyAt(0xffffffff), observations });
  const high = judge(decodeBoundProof(bytes));
  const atBound = judge(proofOf(copyAt(42)));
  const above = judge(proofOf(copyAt(43)));
  const notHis = judge(proofOf(copyAt(0xffffffff, guardians[4])));
  const forged = (() => { const c = copyAt(0xffffffff); c.signature = new Uint8Array(64); return judge(proofOf(c)); })();
  const noHalt = boundSlashStands({ record, proof: decodeBoundProof(bytes), verify, censusSeats: seats.map((s) => s.pub), abandonBlocks: 50, bonds, atHeight: 500 });
  const got = { type: isBoundProof(bytes), id: toHex(boundProofId(bytes)).slice(0, 16), session0xffffffff: [high.verdict, high.bound], atBound42: atBound.verdict, above43: above.verdict, notHis: notHis.verdict, forged: forged.verdict, noHalt: noHalt.verdict };
  console.log('  MEASURED #1269:', JSON.stringify(got));
  assert.equal(high.verdict, true, high.why); assert.equal(high.bound, 42); assert.equal(high.output.sats, 500000n);
  assert.equal(atBound.verdict, false, 'session 42 is the bound itself'); assert.match(atBound.why, /within the halt's bound 42/);
  assert.equal(above.verdict, true);
  assert.equal(notHis.verdict, false); assert.match(notHis.why, /not signed by the guardian the proof accuses/);
  assert.equal(forged.verdict, false);
  assert.equal(noHalt.verdict, false, 'observations short of abandon_blocks prove no halt'); assert.match(noHalt.why, /no halt proven/);
});

// kanban #6725: a proof's observations are bounded before the first signature, and one signer's copies are not all checked
test('#6725 a bound proof with more halt observations than 2 x seats + 8 is refused before any signature is checked; one at the bound is judged', () => {
  const counted = (n) => {
    let checks = 0;
    const p = proofOf(copyAt(43));
    p.observations = Array.from({ length: n }, (_, i) => observations[i % observations.length]);
    const v = boundSlashStands({ record, proof: p, verify: (s, m, k) => { checks++; return verify(s, m, k); }, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, bonds, atHeight: 500 });
    return { verdict: v.verdict, why: v.why, checks };
  };
  const over = counted(2 * seats.length + 9);
  assert.deepEqual([over.verdict, over.why, over.checks], [false, 'more halt observations than the census seats sign', 0]);
  const at = counted(2 * seats.length + 8);
  assert.equal(at.verdict, true, at.why);
});

test('#6725 copies of one seat\'s observation are checked once, its different ones at one session twice at most; id and verdict are those of the list without them', () => {
  let checks = 0;
  const run = (list) => haltProof(list, { record, censusSeats: seats.map((s) => s.pub), abandonBlocks: 10, verify: (s, m, k) => { checks++; return verify(s, m, k); } });
  const once = run(observations); const plain = checks; checks = 0;
  const many = run([...observations, ...Array.from({ length: 100 }, () => observations).flat()]);
  assert.deepEqual([checks, plain], [observations.length, observations.length]);
  assert.equal(once.ok, true, once.why);
  assert.equal(toHex(many.id), toHex(once.id));
  // nine more the first seat really signed at that session, one a block: two of its ten are checked
  checks = 0;
  const own = Array.from({ length: 9 }, (_, i) => signHaltObservation({ federationId, session: 41, firstHeight: observations[0].firstHeight, height: observations[0].height + 1 + i, answering: [], observer: seats[0].pub }, (h) => schnorr.sign(h, seats[0].secret)));
  assert.equal(toHex(run([...observations, ...own]).id), toHex(once.id));
  assert.equal(checks, observations.length + 1);
  // and a gathered list longer than a proof may be is still read here: the bound is on what a proof carries (an arbiter gathers one per seat and session)
  const sessions = Array.from({ length: 3 * seats.length }, (_, i) => signHaltObservation({ federationId, session: 100 + i, firstHeight: 340, height: 351, answering: [], observer: seats[8].pub }, (h) => schnorr.sign(h, seats[8].secret)));
  assert.equal(run([...observations, ...sessions]).session, 41);
});
