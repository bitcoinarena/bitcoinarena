// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit kanban #4609 (wf20 c0 collusion/custody #1): ONE colluding guardian sets an abandonment proof's sinceHeight.
//
// abandonmentProof() takes sinceHeight = MAX(last_seen_height) over the counted attestations, and neither the proof nor
// POST /absence (absences.offer) bounds an attestation's self-declared last_seen_height / height by any chain tip. Guardian A
// stops serving early (abandonment); its colluder B (one more seat, below threshold) signs ONE attestation about A with
// last_seen = 4e9 - 12, height = 4e9. Five honest guardians attest the real absence (last seen 1000). The proof stands at the
// threshold, but its sinceHeight is B's 4e9 - past A's bond maturity - so federation-records' gatherer AND every signing seat
// (guardianSlashStands with `scheduled`) record A DEPARTED "on schedule": no slash, the bond untouched and spendable.
// SAFE: one attester's word cannot move the time a threshold of guardians proves; A stays ABANDONED and slashable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createAbsences } from '../src/absences.js';
import { signAbsence } from '../../arena-protocol/src/absence.js';
import { guardianSlashStands, scheduledDeparture } from '../../arena-protocol/src/federation-slash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const hex = (b) => Buffer.from(b).toString('hex');
const FED = new Uint8Array(32).fill(0x51);
const guardians = Array.from({ length: 7 }, (_, i) => {
  const secret = new Uint8Array(32).fill(i + 11);
  return { secret, nodePubkey: schnorr.getPublicKey(secret), peerKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]),
    operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '', outputs: [{ bondSats: 100000, maturity: 5000 }] };
});
const record = { federationId: FED, threshold: 5, nominal: 7, guardians };
const [A, B, ...honest] = guardians;
const att = (by, lastSeenHeight, height) => signAbsence({ federationId: FED, peerKey: A.peerKey, lastSeenHeight, height, attester: by.nodePubkey }, (m) => schnorr.sign(m, by.secret));

test('one colluding attester cannot move an abandonment past the bond maturity and turn ABANDONED into DEPARTED', () => {
  const seat = createAbsences({ verify, guardiansOf: () => guardians.map((g) => hex(g.nodePubkey)), nodeOf: (_f, p) => (guardians.find((g) => hex(g.peerKey) === p) || {}).nodePubkey && hex(guardians.find((g) => hex(g.peerKey) === p).nodePubkey) });
  for (const h of honest) assert.equal(seat.offer(att(h, 1000, 1020)).ok, true);
  // honest view alone: abandoned since 1000, well before the bond's maturity 5000
  const honestProof = seat.proofFor(record, A.peerKey, 12);
  assert.equal(honestProof.ok, true, honestProof.why);
  assert.equal(honestProof.sinceHeight, 1000);
  // the colluder's single far-future attestation (POST /absence takes it: no tip bound)
  const r = seat.offer(att(B, 4000000000 - 12, 4000000000));
  const p = seat.proofFor(record, A.peerKey, 12);
  assert.equal(p.ok, true, p.why);
  const scheduled = scheduledDeparture({ outputs: A.outputs, departureNotice: 18 });
  const stands = guardianSlashStands({ proof: p, scheduled });
  assert.equal(stands.slash, true, `A stopped at 1000 while its bond is locked to 5000, but one colluder (offer kept=${r.kept}) moved sinceHeight to ${p.sinceHeight}: ${stands.why}`);
  assert.ok(p.sinceHeight <= 1020, `sinceHeight ${p.sinceHeight} is one attester's word, not what the threshold proves`);
});
