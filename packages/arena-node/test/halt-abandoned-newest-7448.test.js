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
  censusAt: async () => census, chainTip: async () => TIP, bondsAt: async () => census, store: { load: () => (held ? [{ federation: toHex(FED), record: toHex(held) }] : []), save: () => {},
    loadAt: () => stored.map(([height, bytes]) => ({ height, record: toHex(bytes) })) } });

// the real halt at 600: every census seat signed it; the three guardians still seated answer and see each other
const observations = nodes.map((n, i) => signHaltObservation({ federationId: FED, session: 40, firstHeight: HALT, height: HALT + 12 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
const views = gs.slice(0, 3).map((n) => signGuardianHaltObservation({ federationId: FED, session: 40, firstHeight: HALT, height: HALT + 15,
  peersSeen: gs.slice(0, 3).filter((x) => x !== n).map((x) => x.guardianKey), guardian: n.guardianKey }, (h) => schnorr.sign(h, n.secret)));
const proofWith = (record, accused = left) => encodeHaltAbandonedProof({ federationId: FED, nodePubkey: accused.pubkey, txid: census[nodes.indexOf(accused)].txid, vout: 0, record, observations, guardianObservations: views });
const judge = (s, bytes, mine = views) => s.haltAbandonedVerdict(bytes, inviteFederationId, null, () => 40, () => mine);

test('a guardian that departed before the halt is not slashed on an older record the filer picked', async () => {
  const kept = new Map(), s = seat(kept);
  await s.restore(inviteFederationId);
  assert.equal(toHex(s.recordOf(toHex(FED)).bytes), toHex(R_NEW), 'fixture: this seat holds the newer record');
  // the newest record spares it; a still seated guardian that answered is spared on the same evidence
  const honest = await judge(s, proofWith(R_NEW));
  assert.equal(honest.verdict, false, `under the newest record it departed before the halt: ${honest.why}`);
  const live = await judge(s, proofWith(R_NEW, gs[1]));
  assert.equal(live.verdict, false, `a guardian that signed is spared: ${live.why}`);
  // the same evidence, wrapped with the record of height 240
  const bytes = proofWith(R_OLD), id = toHex(haltAbandonedProofId(bytes));
  const put = await s.takeHaltAbandonedProof(id, bytes, inviteFederationId);
  assert.equal(put.status, 409, put.why);
  assert.equal(kept.has(id), false);
  const v = await judge(s, bytes);
  assert.equal(v.verdict, false, `the guardian that departed at ${DEPARTED}, ${HALT - DEPARTED} blocks before the halt, is judged on the record of ${OLD}: ${v.why}`);
});

test('a guardian the newest record still seats, silent through the halt, is judged guilty on that record and on an older one', async () => {
  const newest = signedAt(NEW, [], gs), kept = new Map(), s = seat(kept, newest);
  await s.restore(inviteFederationId);
  for (const record of [newest, R_OLD]) {
    const bytes = proofWith(record), id = toHex(haltAbandonedProofId(bytes));
    const put = await s.takeHaltAbandonedProof(id, bytes, inviteFederationId);
    assert.equal(put.status, 201, put.why);
    assert.equal(kept.has(id), true);
    const v = await judge(s, bytes);
    assert.equal(v.verdict, true, v.why);
  }
});

test('a guardian that departed inside the halt\'s window is judged guilty on the newest record and on an older one', async () => {
  const newest = signedAt(HALT - 2, departed(HALT - 5), gs.slice(0, 3)), s = seat(new Map(), newest);
  await s.restore(inviteFederationId);
  for (const record of [newest, R_OLD]) { const v = await judge(s, proofWith(record)); assert.equal(v.verdict, true, v.why); }
});

test('a seat that holds an older record than the proof\'s reads the proof\'s, and one that holds none says nothing', async () => {
  const behind = seat(new Map(), R_OLD);
  await behind.restore(inviteFederationId);
  assert.equal((await judge(behind, proofWith(R_NEW))).verdict, false);
  const none = await judge(seat(new Map(), null), proofWith(R_OLD));
  assert.equal(none.verdict, undefined, none.why);
});

const three = guardians.slice(0, 3);
test('a guardian silent through the halt that the newest record no longer lists is judged by the record of the halt\'s window, held here or shown', async () => {
  const atHalt = signedAt(HALT - 2, [], gs), dropped = signedAt(HALT + 100, [], gs.slice(0, 3), three);
  for (const [stored, shown] of [[[], atHalt], [[[HALT - 2, atHalt]], atHalt], [[[HALT - 2, atHalt]], R_OLD]]) {
    const kept = new Map(), s = seat(kept, dropped, stored);
    await s.restore(inviteFederationId);
    assert.equal(toHex(s.recordOf(toHex(FED)).bytes), toHex(dropped), 'fixture: the newest record held lacks the node');
    const bytes = proofWith(shown), v = await judge(s, bytes);
    assert.equal(v.verdict, true, v.why);
    assert.equal((await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(bytes)), bytes, inviteFederationId)).status, 201);
  }
});

test('a guardian off the records before the halt\'s window: not guilty where its departure is on record, else nothing is said', async () => {
  const gone = signedAt(HALT - 100, [], gs.slice(0, 3), three);
  const told = seat(new Map(), gone, [[NEW, R_NEW]]), untold = seat(new Map(), gone, [[OLD, R_OLD]]);
  await told.restore(inviteFederationId); await untold.restore(inviteFederationId);
  assert.equal((await judge(told, proofWith(R_OLD))).verdict, false);
  const v = await judge(untold, proofWith(R_OLD));
  assert.equal(v.verdict, undefined, v.why);
});
