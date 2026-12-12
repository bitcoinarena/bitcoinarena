// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 d0-pat-halt-1 (P2 accepted before verified, P3, P4): the arbiter's haltProofFromSeats keeps "one per seat and session, the widest span"
// BEFORE it checks the signatures. One census seat's GET /halt-observations answer that carries, for every other observer, an unsigned copy of
// its observation with a wider span (first_height 0) displaces each honest signed observation; the copy then fails its signature check and is
// dropped, so the arbiter sees only the hostile seat's own observation and refuses the halt proof every honest seat lists.
// SAFE: an observation that is not signed by its seat never displaces one that is - the proof stands as it does without the hostile answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, federationRecordId, FEDERATION_STATUS, thresholdOf, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { signHaltObservation, signGuardianHaltObservation, encodeHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { haltProofFromSeats } from '../src/arbiter.js';
import { inviteForGuardians } from '../src/invite.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x39);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = inviteForGuardians(FED, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
const nodes = Array.from({ length: 10 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const guardians = nodes.slice(0, 7);
const row = (n) => ({ peerKey: n.guardianKey, nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' });
const body = { federationId: FED, networkId: NET, invite: INVITE, nominal: 7, threshold: thresholdOf(7),
  guardians: guardians.map(row).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)), status: FEDERATION_STATUS.OPEN,
  successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height: 600 };
const id = federationRecordId(body);
const record = splitSignedRecord(joinSignedRecord(encodeFederationRecord(body), guardians.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))).record;

const honest = nodes.map((s, i) => signHaltObservation({ federationId: FED, session: 28, firstHeight: 909, height: 921 + i, answering: [], observer: s.pubkey }, (h) => schnorr.sign(h, s.secret)));
const gObs = [0, 1, 2, 3].map((i) => signGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 909, height: 925, peersSeen: [0, 1, 2, 3].map((j) => guardians[j].guardianKey), guardian: guardians[i].guardianKey },
  (h) => schnorr.sign(h, guardians[i].secret)));
const asHex = (o) => ({ observation: toHex(encodeHaltObservation(o)), signature: toHex(o.signature) });
const asHexG = (o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) });
const censusSeats = nodes.map((n) => n.pubkey);

test('audit-4624 (wf20-d0-pat-halt-1): one seat\'s unsigned wider copies do not displace the honest seats\' signed halt observations at the arbiter', () => {
  const honestSaid = nodes.slice(0, 9).map(() => ({ observations: honest.map(asHex), guardianObservations: gObs.map(asHexG) }));
  const clean = haltProofFromSeats({ said: honestSaid, record, censusSeats, abandonBlocks: REGTEST_CLOCKS.abandonBlocks });
  // the hostile seat (nodes[9]): its own signed observation plus, for every other observer, a copy at first_height 0 with 64 zero bytes as "signature"
  const forged = honest.slice(0, 9).map((o) => ({ observation: toHex(encodeHaltObservation({ ...o, firstHeight: 0 })), signature: '00'.repeat(64) }));
  const hostile = { observations: [asHex(honest[9]), ...forged], guardianObservations: [] };
  const attacked = haltProofFromSeats({ said: [...honestSaid, hostile], record, censusSeats, abandonBlocks: REGTEST_CLOCKS.abandonBlocks });
  console.log('  MEASURED:', JSON.stringify({ clean: [clean.ok, clean.haltHeight, clean.why || null], attacked: [attacked.ok, attacked.haltHeight ?? null, attacked.why || null] }));
  assert.equal(clean.ok, true, clean.why);
  assert.equal(attacked.ok, true, `one seat's unsigned copies voided the halt proof: ${attacked.why}`);
  assert.equal(attacked.haltHeight, clean.haltHeight);
});
