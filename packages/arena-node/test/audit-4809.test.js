// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4809, wf20 d2-seat-halt-3 (audit, one malicious seat): the seats and the arbiter pick a seat's halt observation by different rules. A seat keeps the NEWEST
// height per observer (halts.js keep), the arbiter the WIDEST span per observer and session (arbiter.js haltProofFromSeats). One census seat signs two
// observations of the same halt at the same session S: A (first_height late, highest height) it POSTs to every seat, B (first_height early, a wider span
// but a lower height) it lists only in its own GET /halt-observations. Every honest seat proves the halt with A; the arbiter proves it with B. The halt
// height is the quorum-th smallest first_height, so it moves by one honest value, the proof id differs, and liquidationFromSeats refuses the halt proof
// every pass ("this arbiter's own check makes another halt proof than the one the seats list"): a federation proven halted by its seats is never
// liquidated. (Not the session-29 void of the known card: every observation here names the halted session S.)
// SAFE: the arbiter settles the halt proof the honest seats list when one seat signs a second observation of the same session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, federationRecordId, FEDERATION_STATUS, thresholdOf, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { signHaltObservation, signGuardianHaltObservation, haltProof, encodeHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { liquidationFromSeats, haltProofFromSeats, verifyHaltRecord } from '../src/arbiter.js';
import { inviteForGuardians, readInvite } from '../src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x3a), FID = toHex(FED);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = inviteForGuardians(FED, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
const inviteFederationId = (inv) => fromHex(readInvite(inv).federationId);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const nodes = Array.from({ length: 10 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const guardians = nodes.slice(0, 7);
const KEYS = guardians.map((g) => g.guardianKey);
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0x20 + i), vout: 0, bondSats: 50000n,
  advert: { operatorId: `op${i}`, endpoint: `https://seat-${i}.example`, guardianOf: i < 7 ? [{ federationId: FED, guardianKey: n.guardianKey }] : [] } }));
const row = (n) => ({ peerKey: n.guardianKey, nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' });
const body = (height, status) => ({ federationId: FED, networkId: NET, invite: INVITE, nominal: 7, threshold: thresholdOf(7),
  guardians: guardians.map(row).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)), status: FEDERATION_STATUS[status],
  successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height });
const signed = (b, by) => { const id = federationRecordId(b); return toHex(joinSignedRecord(encodeFederationRecord(b), by.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))); };
const OPEN = signed(body(600, 'OPEN'), guardians);
const record = splitSignedRecord(fromHex(OPEN)).record;
const AB = REGTEST_CLOCKS.abandonBlocks;
const obs = (n, firstHeight, height) => signHaltObservation({ federationId: FED, session: 28, firstHeight, height, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret));
// nine honest seats first saw session 28 on their own passes, a block apart (900..908)
const honest = nodes.slice(0, 9).map((n, i) => obs(n, 900 + i, 900 + i + AB + 5));
const M = nodes[9];
const A = obs(M, 909, 909 + AB + 20);        // POSTed to every seat: the newest height, kept by each
const B = obs(M, 800, 909 + AB + 19);        // listed to the arbiter only: a wider span, a lower height
const gObs = [0, 1, 2, 3].map((i) => signGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 900, height: 909 + AB + 30, peersSeen: [0, 1, 2, 3].map((j) => guardians[j].guardianKey), guardian: guardians[i].guardianKey },
  (h) => schnorr.sign(h, guardians[i].secret)));
const asHex = (o) => ({ observation: toHex(encodeHaltObservation(o)), signature: toHex(o.signature) });
const asHexG = (o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) });

test('audit-4809 (wf20-d2-seat-halt-3): one seat\'s second observation of the same session makes the arbiter refuse the halt proof every honest seat lists', async () => {
  // what each honest seat proves: its kept set, the newest per observer (A for M)
  const seatProof = haltProof([...honest, A], { record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB, verify, guardianObservations: gObs });
  // GET /halt-observations at the seats: the honest seats list what they keep, M lists B as well
  const said = [...nodes.slice(0, 9).map(() => ({ observations: [...honest, A].map(asHex), guardianObservations: gObs.map(asHexG) })), { observations: [B].map(asHex), guardianObservations: [] }];
  const mine = haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB });
  const rows = nodes.map(() => ({ federation: FID, haltRecord: null, record: OPEN, haltProof: { session: 28, id: toHex(seatProof.id) }, spentSet: null }));
  const got = await liquidationFromSeats(FID, rows, { seatCount: rows.length, clocks: REGTEST_CLOCKS,
    verifyHalt: (bytes) => verifyHaltRecord(bytes, { fid: FID, keys: KEYS, census, tip: 1200, networkId: NET, inviteFederationId }),
    verifyHaltProof: async () => haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB }) });
  console.log('  MEASURED:', JSON.stringify({ seatHaltHeight: seatProof.haltHeight, arbiterHaltHeight: mine.ok ? mine.haltHeight : mine.why, settled: got.ok, why: got.why || null }));
  assert.equal(seatProof.ok, true);
  assert.equal(got.ok, true, `the halt proof all ten seats list is refused: ${got.why}`);
});

test('audit-4809: a second observation listed to the arbiter alone moves nothing when it has the NEWEST height either (no "newest" rule hole)', async () => {
  const A2 = obs(M, 800, 909 + AB + 20);     // POSTed to every seat: early first_height
  const B2 = obs(M, 909, 909 + AB + 40);     // listed only by M: later first_height, a newer height
  const seatProof = haltProof([...honest, A2], { record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB, verify, guardianObservations: gObs });
  const said = [...nodes.slice(0, 9).map(() => ({ observations: [...honest, A2].map(asHex), guardianObservations: gObs.map(asHexG) })), { observations: [B2, B2, B2].map(asHex), guardianObservations: [] }];
  const mine = haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB });
  assert.equal(seatProof.ok, true);
  assert.equal(mine.ok, true);
  assert.equal(mine.haltHeight, seatProof.haltHeight);
  assert.equal(toHex(mine.proof.id), toHex(seatProof.id));
});

test('kanban #6200: one guardian\'s newer view, or a second one of the same height, handed to one seat alone does not move the arbiter\'s proof away from the one the other seats make', () => {
  const view = (height, peersSeen) => signGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 900, height, peersSeen, guardian: guardians[3].guardianKey }, (h) => schnorr.sign(h, guardians[3].secret));
  const seatProof = haltProof([...honest, A], { record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB, verify, guardianObservations: gObs });
  for (const B3 of [view(909 + AB + 31, []), view(909 + AB + 30, [])]) {
    const said = [...nodes.slice(0, 9).map(() => ({ observations: [...honest, A].map(asHex), guardianObservations: gObs.map(asHexG) })),
      { observations: [...honest, A].map(asHex), guardianObservations: [B3, B3, B3, ...gObs.slice(0, 3)].map(asHexG) }, { observations: 7, guardianObservations: 7 }];
    const mine = haltProofFromSeats({ said, record, censusSeats: nodes.map((n) => n.pubkey), abandonBlocks: AB });
    assert.equal(mine.ok, true, mine.why);
    assert.equal(toHex(mine.proof.id), toHex(seatProof.id));
  }
});
