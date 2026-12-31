// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHO LEFT A FEDERATION BEFORE ITS HALT IS READ FROM THE RECORDS HELD HERE (kanban #7448). A HaltAbandonedProof carries a federation record the filer picks; the
// seat that judges it reads the accused and its departure from the newest record in force in the halt's window that lists it. A guardian that departed with notice before the halt's window is not
// judged ABANDONED on an older record; one that stayed silent, or departed inside the window, is - on whichever record the proof carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord, GONE } from '../../arena-protocol/src/federation-record.js';
import { encodeHaltAbandonedProof, haltAbandonedProofId } from '../../arena-protocol/src/halt-abandoned-slash.js';
import { signHaltObservation, signGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x3b), INVITE = `fed:${toHex(FED)}`, inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);
const OLD = 240, DEPARTED = 250, NEW = 400, HALT = 600, TIP = 900;
const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x70 + i)]) }; });
const gs = nodes.slice(0, 4), left = gs[3];
const advertOf = (n, i) => ({ nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000, endpoint: `wss://seat-${i}.example`,
  ...(i < 4 ? { guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } : {}) });
const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 100000n, height: 120, advert: advertOf(n, i) }));
const guardians = gs.map((n, i) => ({ nodePubkey: n.pubkey, peerKey: n.guardianKey, operatorId: `op${i}`, bondTxid: new Uint8Array(32).fill(0xa0 + i), bondVout: 0, bondSats: 100000n, endpoint: `wss://g${i}.example` }));
const departed = (sinceHeight) => [{ peerKey: left.guardianKey, sinceHeight, kind: GONE.DEPARTED, proofRef: new Uint8Array(32).fill(0xdd) }];
const signedAt = (height, gone, signers, listed = guardians) => {
  const body = buildFederationRecord({ federationId: FED, networkId: NETWORK_ID_REGTEST, invite: INVITE, nominal: listed.length, guardians: listed, gone, height, reserveSats: 0n });
  return joinSignedRecord(encodeFederationRecord(body), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(federationRecordId(body), n.secret) })));
};
const R_OLD = signedAt(OLD, [], gs);
const R_NEW = signedAt(NEW, departed(DEPARTED), gs.slice(0, 3));

const seat = (kept, held = R_NEW, stored = []) => federationRecords({ round: { pubkey: nodes[6].pubkey, identity: { secret: nodes[6].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } },
  roster: { censusFor: () => ({ ok: true, entries: census }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
  inviteFor: () => null, networkId: NETWORK_ID_REGTEST, abandonBlocks: 10, keepProof: (id, b) => kept.set(id, b), proofOf: (id) => kept.get(id) || null,
  censusAt: async () => census, chainTip: async () => TIP, bondsAt: async (h) => bondsNow(h), nodesOf: (f) => (toHex(f) === toHex(FED) ? gs.map((n) => toHex(n.pubkey)) : null), store: { load: () => (held ? [{ federation: toHex(FED), record: toHex(held) }] : []), save: () => {},
    loadAt: () => stored.map(([height, bytes]) => ({ height, record: toHex(bytes) })) } });

// the real halt at 600: every census seat signed it; the three guardians still seated answer and see each other
const observations = nodes.map((n, i) => signHaltObservation({ federationId: FED, session: 40, firstHeight: HALT, height: HALT + 12 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
const views = gs.slice(0, 3).map((n) => signGuardianHaltObservation({ federationId: FED, session: 40, firstHeight: HALT, height: HALT + 15,
  peersSeen: gs.slice(0, 3).filter((x) => x !== n).map((x) => x.guardianKey), guardian: n.guardianKey }, (h) => schnorr.sign(h, n.secret)));
const proofWith = (record, accused = left) => encodeHaltAbandonedProof({ federationId: FED, nodePubkey: accused.pubkey, txid: census[nodes.indexOf(accused)].txid, vout: 0, record, observations, guardianObservations: views });
const judge = (s, bytes, mine = views) => s.haltAbandonedVerdict(bytes, inviteFederationId, null, () => 40, () => mine);


// kanban #8022 (rd-8022e): three bonded strangers (nodes 4 to 6) whose adverts name the genuine keys 0 to 2; the filer's record is the genuine one
let bondsNow = () => census;
for (const i of [4, 5, 6]) census[i].advert.guardianOf = [{ federationId: FED, guardianKey: nodes[i - 4].guardianKey }];
const forgedRows = [...[4, 5, 6].map((i) => ({ ...guardians[i - 4], nodePubkey: nodes[i].pubkey, bondTxid: census[i].txid })), guardians[3]];
const forged = (gone) => signedAt(NEW, gone, nodes.slice(4), forgedRows);
// all four genuine guardians answer the halt, the victim (gs[3]) too, and name each other
const allViews = gs.map((n) => signGuardianHaltObservation({ federationId: FED, session: 40, firstHeight: HALT, height: HALT + 15,
  peersSeen: gs.filter((x) => x !== n).map((x) => x.guardianKey), guardian: n.guardianKey }, (h) => schnorr.sign(h, n.secret)));
const proofAll = encodeHaltAbandonedProof({ federationId: FED, nodePubkey: left.pubkey, txid: census[3].txid, vout: 0, record: R_OLD, observations, guardianObservations: allViews });
// kanban #8022: the strangers' record stands in the store as a row saved before, kept and history; it is neither kept nor read any more
const run = async (t, held, bytes, mine) => {
  const s = seat(new Map(), held, [[NEW, held]]); await s.restore(inviteFederationId);
  const k = s.recordOf(toHex(FED));
  if (held === R_OLD) assert.equal(toHex(k.bytes), toHex(held), 'fixture: the held record');
  else assert.ok(!k, 'the strangers\' record is not kept');
  const v = await judge(s, bytes, mine), put = await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(bytes)), bytes, inviteFederationId);
  t.diagnostic(`verdict ${v.verdict}: ${v.why} | PUT ${put.status} ${put.why || ''}`); return { v, put };
};
test('control: the genuine record held: a guardian that answered the halt keeps its bond', async (t) => {
  const { v } = await run(t, R_OLD, proofAll, allViews); assert.equal(v.verdict, false, v.why); });
test('RED 1: strangers\' record held (victim gone inside the window), genuine record in the proof: a guardian that answered keeps its bond', async (t) => {
  const { v, put } = await run(t, forged(departed(HALT - 5)), proofAll, allViews); assert.notEqual(v.verdict, true, v.why); assert.notEqual(put.status, 201); });
test('RED 2: strangers\' record held (departure hidden), the victim left at 250 and its advert no longer names the federation', async (t) => {
  bondsNow = (h) => census.map((e, i) => (i === 3 && h > DEPARTED ? { ...e, advert: { ...e.advert, guardianOf: [] } } : e));
  try { const { v, put } = await run(t, forged([]), proofWith(R_OLD), views); assert.notEqual(v.verdict, true, v.why); assert.notEqual(put.status, 201, 'the door keeps the proof'); } finally { bondsNow = () => census; } });
