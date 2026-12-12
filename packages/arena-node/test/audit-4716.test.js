// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4716 (wf20 d0-outsider-halt-1): §23A.5 - "The seats' observations still prove THAT the federation halted (the quorum, S, the halt height, the voids); WHO is
// slashed is read from the guardians' own signatures." A guardian's own halt observation decides only who is ABANDONED. Yet the arbiter's
// haltProofFromSeats takes the highest session named by ANY guardian observation as `laterSession`: one guardian of the halted federation (the very
// one the proof would slash) signs one observation naming session S+1, posts it to any seat's public POST /guardian-halt-observations (taken: signed by
// its node key), every seat lists it, and the arbitration set refuses the halt proof for good - no liquidation, no claim paid, no slash.
// SAFE: one guardian's own signed view does not void a halt that a quorum of census seats proved at S.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, federationRecordId, FEDERATION_STATUS, thresholdOf, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { signHaltObservation, signGuardianHaltObservation, haltProof, encodeHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { liquidationFromSeats, haltProofFromSeats } from '../src/arbiter.js';
import { createHalts } from '../src/halts.js';
import { inviteForGuardians } from '../src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x39), FID = toHex(FED);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = inviteForGuardians(FED, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const nodes = Array.from({ length: 10 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const guardians = nodes.slice(0, 7);
const row = (n) => ({ peerKey: n.guardianKey, nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' });
const body = (height, status) => ({ federationId: FED, networkId: NET, invite: INVITE, nominal: 7, threshold: thresholdOf(7),
  guardians: guardians.map(row).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)), status: FEDERATION_STATUS[status],
  successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height });
const signed = (b, by) => { const id = federationRecordId(b); return toHex(joinSignedRecord(encodeFederationRecord(b), by.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))); };
const OPEN = signed(body(600, 'OPEN'), guardians);
const record = splitSignedRecord(fromHex(OPEN)).record;

// every census node observes the halt at session 28 from 909; guardians 0..3 still sign and see each other (4, 5, 6 are gone: ABANDONED)
const obsAt = (session, from = nodes) => from.map((s, i) => signHaltObservation({ federationId: FED, session, firstHeight: 909, height: 921 + i, answering: [], observer: s.pubkey }, (h) => schnorr.sign(h, s.secret)));
const gObs = [0, 1, 2, 3].map((i) => signGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 909, height: 925, peersSeen: [0, 1, 2, 3].map((j) => guardians[j].guardianKey), guardian: guardians[i].guardianKey },
  (h) => schnorr.sign(h, guardians[i].secret)));
const asHex = (o) => ({ observation: toHex(encodeHaltObservation(o)), signature: toHex(o.signature) });
const asHexG = (o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) });
const proof = haltProof(obsAt(28), { record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: 10, verify, guardianObservations: gObs });
const listing = () => ({ federation: FID, haltRecord: null, record: OPEN, haltProof: { session: 28, id: toHex(proof.id) }, spentSet: null });

test('wf20-d0-outsider-halt-1: one guardian\'s self-signed "session 29" view, taken at a seat\'s public door, does not void a halt a census quorum proved', async () => {
  assert.equal(proof.ok, true);
  assert.ok(proof.abandoned.map(toHex).includes(toHex(guardians[6].guardianKey)), 'guardian 6 is ABANDONED by the proof (it signs nothing at S)');
  // guardian 6 (the one to be slashed) signs one view naming session 29 - its own word, no other guardian, no seat saw session 29
  const lie = signGuardianHaltObservation({ federationId: FED, session: 29, firstHeight: 909, height: 930, peersSeen: [], guardian: guardians[6].guardianKey },
    (h) => schnorr.sign(h, guardians[6].secret));
  // the seat's public door takes it (signed by the node key the record binds to that guardian) and lists it
  const seat = createHalts({ records: { list: () => [{ federation: FID }], recordOf: (f) => (f === FID ? { record, status: 'CRITICAL' } : null) },
    censusSeats: () => nodes.map((n) => n.pubkey), clocks: { abandonBlocks: 10 }, verify, sign: () => new Uint8Array(64), ownKey: nodes[9].pubkey,
    height: async () => 1000, ask: async () => 28 });
  for (const g of gObs) seat.takeGuardian(asHexG(g));
  const took = seat.takeGuardian(asHexG(lie));
  const listedG = seat.listGuardian(FID);
  // every seat now hands the arbiter the census quorum's observations at 28 and the guardian views it holds
  const said = nodes.map(() => ({ observations: obsAt(28).map(asHex), guardianObservations: listedG }));
  const check = () => haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: REGTEST_CLOCKS.abandonBlocks, verify });
  const rows = nodes.slice(0, 7).map(() => listing());
  const liq = await liquidationFromSeats(FID, rows, { seatCount: rows.length, clocks: REGTEST_CLOCKS, verifyHalt: () => ({ ok: false, why: 'no record' }), verifyHaltProof: check });
  console.log('  MEASURED wf20-d0-outsider-halt-1:', JSON.stringify({ doorTook: [took.ok, took.status], listedGuardianViews: listedG.length, arbiter: check().ok ? 'ok' : check().why, liquidation: [liq.ok, liq.ok ? liq.haltHeight : liq.why] }));
  assert.equal(took.ok, true, 'the public door took the guardian\'s view');
  assert.equal(check().ok, true, `one guardian's own view voided the halt: ${check().why}`);
  assert.equal(liq.ok, true, liq.why);
});
