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

// kanban #6725, THROUGH THE ARBITER'S GATHERING: the lists of all seats are joined here. A dishonest seat that writes observations naming honest
// seats and guardians, listed first, takes no seat's word away: each row is verified before it is kept.
test('#6725 one seat\'s forged observations naming seven honest seats and the guardians, listed first, leave the arbiter\'s halt proof as it was', () => {
  const eight = [...nodes.slice(0, 7), M], rows = [...honest.slice(0, 7), A];
  const given = { record, censusSeats: eight.map((n) => n.pubkey), abandonBlocks: AB };
  const list = { observations: rows.map(asHex), guardianObservations: gObs.map(asHexG) };
  const plain = haltProofFromSeats({ said: eight.map(() => list), ...given });
  assert.equal(plain.ok, true, plain.why);
  for (const n of [2, 20]) {
    const junk = (x) => Array.from({ length: n }, (_, k) => ({ observation: x.observation, signature: toHex(new Uint8Array(64).fill(k + 1)) }));
    const theirs = { observations: [...list.observations.slice(0, 7).flatMap(junk), ...list.observations], guardianObservations: [...list.guardianObservations.flatMap(junk), ...list.guardianObservations] };
    const got = haltProofFromSeats({ said: [theirs, ...eight.slice(0, 7).map(() => list)], ...given });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual([got.proof.observers, got.proof.signers, got.proof.abandoned, got.proof.id], [plain.proof.observers, plain.proof.signers, plain.proof.abandoned, plain.proof.id]);
  }
});

// ONE SEAT'S JUNK DOES NOT STOP THE ARBITER (kanban #6725): 4,096 rows of each kind of one answer were taken, each forged one checked in one
// synchronous run. An answer counts as many rows as an honest seat can hold, with room (2 x seats + 8, guardians 2 x guardians + 8), and an exact
// copy is checked once.
const censusSeats = nodes.map((n) => n.pubkey);
const whole = { observations: [...honest, A].map(asHex), guardianObservations: gObs.map(asHexG) };
const counted = (said) => {
  let checks = 0;
  const got = haltProofFromSeats({ said, record, censusSeats, abandonBlocks: AB, verify: (s, m, k) => { checks += 1; return verify(s, m, k); } });
  return { got, checks };
};
const forged = (n, step) => ({ observations: Array.from({ length: n }, (_, k) => asHex({ ...A, height: A.height + step * (k + 1) })),
  guardianObservations: Array.from({ length: n }, (_, k) => asHexG({ ...gObs[0], height: gObs[0].height + step * (k + 1) })) });

test('kanban #6725: of one answer\'s 4,096 forged rows of each kind at most 2 x seats + 8 (guardians: 2 x guardians + 8) are checked', () => {
  const plain = counted(Array(9).fill(whole));
  const junk = counted([forged(4096, 1), ...Array(9).fill(whole)]);
  assert.equal(junk.got.ok, true, junk.got.why);
  assert.equal(toHex(junk.got.proof.id), toHex(plain.got.proof.id));
  assert.equal(junk.checks - plain.checks, (2 * 10 + 8) + (2 * 7 + 8));
});

test('kanban #6725: an exact forged copy is checked once, however often and by however many seats it is listed', () => {
  const plain = counted(Array(9).fill(whole));
  const one = forged(1, 1);
  const copies = { observations: Array(20).fill(one.observations[0]), guardianObservations: Array(20).fill(one.guardianObservations[0]) };
  const junk = counted([copies, copies, ...Array(9).fill(whole)]);
  assert.equal(junk.got.ok, true, junk.got.why);
  assert.equal(junk.checks - plain.checks, 2);
});

test('kanban #6725: honest answers give one verdict and id in every order, wherever a junk answer stands; its rows are cut from it alone', () => {
  const want = counted(Array(9).fill(whole)).got;
  const rows = [...honest, A];
  const answers = rows.slice(0, 9).map((_, i) => ({ observations: [...rows.slice(i), ...rows.slice(0, i)].map(asHex), guardianObservations: [...gObs.slice(i % 4), ...gObs.slice(0, i % 4)].map(asHexG) }));
  const bad = forged(100, 1);
  const junk = { observations: [...bad.observations, ...rows.map(asHex)], guardianObservations: [...bad.guardianObservations, ...gObs.map(asHexG)] };
  for (let at = 0; at <= answers.length; at++) {
    const said = [...answers.slice(at), ...answers.slice(0, at)];
    said.splice(at, 0, junk);
    const got = counted(said).got;
    assert.equal(got.ok, true, got.why);
    assert.equal(got.haltHeight, want.haltHeight);
    assert.equal(toHex(got.proof.id), toHex(want.proof.id));
  }
});

test('kanban #6725: one honest answer, a row for every census seat and guardian, is read whole', () => {
  const got = counted([whole]).got;
  assert.equal(got.ok, true, got.why);
  assert.equal(got.proof.observers, 10);
  assert.equal(toHex(got.proof.id), toHex(counted(Array(9).fill(whole)).got.proof.id));
});

test('kanban #6725: a seat\'s answer past the byte bound names nothing, the other seats\' answers are read', async () => {
  const { haltAnswers, HALT_ANSWER_MAX_BYTES } = await import('../src/arbiter.js');
  const asked = [];
  const got = await haltAnswers(['http://long', 'http://honest', 'http://silent'], FID, { fetch: async (url) => {
    asked.push(url);
    if (url.startsWith('http://silent')) throw new Error('no answer');
    return new Response(url.startsWith('http://long') ? JSON.stringify({ ...whole, more: 'x'.repeat(HALT_ANSWER_MAX_BYTES) }) : JSON.stringify(whole));
  } });
  assert.deepEqual(asked, ['long', 'honest', 'silent'].map((s) => `http://${s}/halt-observations?federation=${FID}`));
  assert.deepEqual(got, [whole]);
});

test('kanban #6725: the answer of the largest honest census (1024 seats) passes the byte bound four times', async () => {
  const { haltAnswers, HALT_ANSWER_MAX_BYTES } = await import('../src/arbiter.js');
  const answering = guardians.map((g) => g.guardianKey), signature = 'ab'.repeat(64);
  const seats = Array.from({ length: 1024 }, (_, i) => { const k = new Uint8Array(32); k[0] = i >> 8; k[1] = i & 255; return k; });
  const big = JSON.stringify({ node: toHex(seats[0]), federation: FID, seen: { session: 28, firstHeight: 900, heard: true },
    observations: seats.map((observer) => ({ observation: toHex(encodeHaltObservation({ federationId: FED, session: 28, firstHeight: 900, height: 1200, answering, observer })), signature })),
    guardianObservations: answering.map((guardian) => ({ observation: toHex(encodeGuardianHaltObservation({ federationId: FED, session: 28, firstHeight: 900, height: 1200, peersSeen: answering, guardian })), signature })),
    proof: { session: 28, observers: seats.map(toHex) } });
  assert.ok(4 * big.length <= HALT_ANSWER_MAX_BYTES, `${big.length} bytes, bound ${HALT_ANSWER_MAX_BYTES}`);
  const got = await haltAnswers(['http://big'], FID, { fetch: async () => new Response(big) });
  assert.equal(got[0].observations.length, 1024);
});
