// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4689 - wf20 d1-seat-halt-1 (angle: ONE MALICIOUS SEAT OPERATOR; a way around #1223 on the arbiter's side, sibling of d0-outsider-halt-1 which is the
// GUARDIAN-observation door): halts.js proofOf was fixed in #1223 so that "one census seat's observation at a huge session" no longer voids a halt -
// a seat voids only on a session IT saw. The arbiter's haltProofFromSeats does not hold that rule: it takes the highest session named by ANY seat
// observation it was handed (signature checked against the key the observation names, census membership not checked) as `laterSession`. One census
// seat signs its own observation at session 4294967295 (heights inside the tip slack), POSTs it to every seat's POST /halt-observations (taken: an
// active census seat, signed), every seat lists it, and the arbitration set refuses the quorum's halt proof for good - no liquidation, no claim, no slash.
// SAFE: one seat's signed word on a later session does not void a halt a census quorum proved at S (as halts.js #1223 holds for each seat).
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

test('wf20-d1-seat-halt-1: one census seat\'s observation at a made-up later session, taken at the seats\' door, does not void the halt at the arbiter', async () => {
  assert.equal(proof.ok, true);
  const bad = nodes[9];
  const lie = signHaltObservation({ federationId: FED, session: 0xffffffff, firstHeight: 990, height: 1000, answering: [], observer: bad.pubkey }, (h) => schnorr.sign(h, bad.secret));
  // an honest seat (node 0): it takes the hostile seat's observation and lists it
  const seat = createHalts({ records: { list: () => [{ federation: FID }], recordOf: (f) => (f === FID ? { record, status: 'CRITICAL' } : null) },
    censusSeats: () => nodes.map((n) => n.pubkey), clocks: { abandonBlocks: 10 }, verify, sign: (h) => schnorr.sign(h, nodes[0].secret), ownKey: nodes[0].pubkey,
    height: async () => 1000, ask: async () => 28 });
  await seat.refreshTip();
  for (const o of obsAt(28, nodes.slice(0, 9))) seat.take(asHex(o));
  const took = seat.take(asHex(lie));
  for (const g of gObs) seat.takeGuardian(asHexG(g));
  // the seat's own proof still stands (#1223: a session only this one seat names does not void it there)
  const ownProof = seat.proofOf(FID);
  const said = nodes.map(() => ({ observations: seat.list(FID), guardianObservations: seat.listGuardian(FID) }));
  const check = () => haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: REGTEST_CLOCKS.abandonBlocks, verify });
  const pid = ownProof ? toHex(ownProof.id) : toHex(proof.id);
  const rows = nodes.slice(0, 7).map(() => ({ federation: FID, haltRecord: null, record: OPEN, haltProof: { session: 28, id: pid }, spentSet: null }));
  const liq = await liquidationFromSeats(FID, rows, { seatCount: rows.length, clocks: REGTEST_CLOCKS, verifyHalt: () => ({ ok: false, why: 'no record' }), verifyHaltProof: check });
  console.log('  MEASURED wf20-d1-seat-halt-1:', JSON.stringify({ doorTook: [took.ok, took.status], seatProof: ownProof ? ownProof.session : null, listed: seat.list(FID).length,
    arbiter: check().ok ? 'ok' : check().why, liquidation: [liq.ok, liq.ok ? liq.haltHeight : liq.why] }));
  assert.equal(took.ok, true, 'the seats\' door took the hostile seat\'s observation');
  assert.ok(ownProof, 'each honest seat still proves the halt itself (#1223)');
  assert.equal(check().ok, true, `one seat's signed made-up session voided the halt at the arbiter: ${check().why}`);
  assert.equal(liq.ok, true, liq.why);
});
