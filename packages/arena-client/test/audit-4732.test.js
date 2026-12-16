// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4732 (wf20 c1-page-custody 2): ONE SEAT GETS TWO VOTES IN A FEDERATION'S AGE (#1323 "one seat cannot make a young federation look old").
// federations.js federationStatuses reads each seat's GET /federations and keeps up to FEDERATION_ROWS_PER_SEAT (2) rows per federation
// from each seat - and adds every kept row's unsigned, self-declared `firstHeight` to the median (add(firsts, fid, f.firstHeight)), before
// and whatever the row's record verifies to. An honest seat serves one row with a firstHeight (federation-records.js list(); its 'beside' /
// 'held' rows carry none), so one hostile seat that lists the same genuine record twice with firstHeight 0 casts two votes; the page takes the
// LOWER median. Two honest seats + that one seat: [0, 0, H, H] -> 0 - a federation a few blocks old reads as ancient, tooYoung() answers false
// and depositFederation sends players' first deposits into it (the #1323 drain_blocks hold is gone).
// SAFE BEHAVIOUR: one seat counts once in the age median (and only with a row that verifies): the age stays the honest seats' H.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationStatuses, tooYoung, depositFederation } from '../src/federations.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

test('one seat listing a genuine record twice with firstHeight 0 does not make a young federation old', async () => {
  const FED = new Uint8Array(32).fill(0x37), fid = Buffer.from(FED).toString('hex');
  const invite = inviteForGuardians(FED, [{ url: 'wss://g.example/', peer: 0 }]);
  const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
  const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 50000n, advert: { guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } }));
  const HEIGHT = 156036;
  const r = buildFederationRecord({ federationId: FED, networkId: new Uint8Array(32).fill(0x10), invite, nominal: 7, height: HEIGHT,
    guardians: census.map((e) => ({ peerKey: e.advert.guardianOf[0].guardianKey, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: 0, endpoint: '', bondSats: 50000n })) });
  const id = federationRecordId(r);
  const hex = Buffer.from(joinSignedRecord(encodeFederationRecord(r), nodes.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))).toString('hex');
  const FIRST = HEIGHT - 10;   // the honest seats: the federation's first record is 10 blocks old
  const answers = {
    'https://honest-1.example': [{ federation: fid, record: hex, firstHeight: FIRST }],
    'https://honest-2.example': [{ federation: fid, record: hex, firstHeight: FIRST }],
    'https://hostile.example': [{ federation: fid, record: hex, firstHeight: 0 }, { federation: fid, record: hex, firstHeight: 0 }],
  };
  const fetcher = async (u) => { const base = String(u).replace(/\/federations$/, ''); return new Response(JSON.stringify({ federations: answers[base] }), { status: 200 }); };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const all = await federationStatuses({ nodes: Object.keys(answers), census, verify, fetcher });
  const st = all.get(fid);
  assert.equal(st.status, 'OPEN', 'the genuine record stands');
  const young = tooYoung(st, { drainBlocks: 4032 });
  const pick = depositFederation({ lobbyInvite: 'lobby', statuses: [{ ...st, invite }], drainBlocks: 4032 });
  console.log(`  honest seats say firstHeight ${FIRST} (10 blocks old), one hostile seat lists two rows at 0: the page reads firstHeight ${st.firstHeight}, tooYoung ${young}, first deposit -> ${pick.federation ? pick.federation.slice(0, 8) : 'lobby'}`);
  assert.equal(st.firstHeight, FIRST, `one seat's two rows set the federation's age: firstHeight ${st.firstHeight}, not the honest ${FIRST}`);
  assert.equal(young, true);
});

test('a seat whose record does not verify casts no age vote (kanban #4732)', async () => {
  const FED = new Uint8Array(32).fill(0x38), fid = Buffer.from(FED).toString('hex');
  const invite = inviteForGuardians(FED, [{ url: 'wss://g.example/', peer: 0 }]);
  const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
  const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 50000n, advert: { guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } }));
  const HEIGHT = 156036;
  const r = buildFederationRecord({ federationId: FED, networkId: new Uint8Array(32).fill(0x10), invite, nominal: 7, height: HEIGHT,
    guardians: census.map((e) => ({ peerKey: e.advert.guardianOf[0].guardianKey, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: 0, endpoint: '', bondSats: 50000n })) });
  const id = federationRecordId(r);
  const hex = Buffer.from(joinSignedRecord(encodeFederationRecord(r), nodes.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))).toString('hex');
  const forged = Buffer.from(joinSignedRecord(encodeFederationRecord(r), nodes.map((n) => ({ nodePubkey: n.pubkey, signature: new Uint8Array(64).fill(1) })))).toString('hex');
  const FIRST = HEIGHT - 10;
  const answers = {
    'https://honest.example': [{ federation: fid, record: hex, firstHeight: FIRST }],
    'https://hostile.example': [{ federation: fid, record: forged, firstHeight: 0 }],
  };
  const fetcher = async (u) => { const base = String(u).replace(/\/federations$/, ''); return new Response(JSON.stringify({ federations: answers[base] }), { status: 200 }); };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const st = (await federationStatuses({ nodes: Object.keys(answers), census, verify, fetcher })).get(fid);
  assert.equal(st.status, 'OPEN');
  assert.equal(st.firstHeight, FIRST);
  assert.equal(tooYoung(st, { drainBlocks: 4032 }), true);
});
