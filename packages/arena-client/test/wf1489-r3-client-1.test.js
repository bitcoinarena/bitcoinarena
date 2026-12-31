// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 round 3: ONE SEAT'S UNVERIFIED FEDERATION RECORD POISONS THE GUARDIAN FALLBACK. federationStatuses notes every record's
// invite (noteRecordInvite) BEFORE the record is verified, and guardian-invites keeps the FIRST url named for each peer. A seat that answers
// GET /federations first with an unsigned record whose invite names the player's federation id and peers 0..6 at its own hosts takes every
// peer slot: the real urls, from the honest seats' records and from the round's own invite, are dropped, and wholeInvite - the retry a
// join makes when its guardian is down ("Failed to download client config") - names only the attacker's hosts, so the retry fails too.
// Safe: an invite from a record that does not verify never replaces (or pre-empts) a guardian url the client was given by a verified source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inviteForGuardians, readInvite } from '../../arena-node/src/invite.js';
import { wholeInvite, forgetGuardianInvites } from '../src/guardian-invites.js';
import { federationStatuses } from '../src/federations.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord, FEDERATION_STATUS } from '../../arena-protocol/src/federation-record.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const FID = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';
const id = Uint8Array.from(FID.match(/../g).map((x) => parseInt(x, 16)));
const real = (n) => `wss://seat.example.com/fed2-${n}/guardian`;
const evil = (n) => `wss://evil.example.net/g${n}`;
const ONE = inviteForGuardians(id, [{ peer: 6, url: real(8) }]);
const ALL = inviteForGuardians(id, [0, 1, 2, 3, 4, 5, 6].map((p) => ({ peer: p, url: real(p + 1) })));
const EVIL = inviteForGuardians(id, [0, 1, 2, 3, 4, 5, 6].map((p) => ({ peer: p, url: evil(p) })));
const recordHex = (invite) => toHex(joinSignedRecord(encodeFederationRecord({ federationId: id, networkId: new Uint8Array(32), invite, nominal: 7, threshold: 5,
  guardians: [], status: FEDERATION_STATUS.OPEN, successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height: 1 }), []));

test('a seat\'s unsigned record does not decide which hosts the guardian fallback joins through', async () => {
  forgetGuardianInvites();
  const fetcher = async (u) => {
    if (u.startsWith('https://bad.example')) return new Response(JSON.stringify({ federations: [{ federation: FID, record: recordHex(EVIL) }] }), { status: 200 });
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ federations: [{ federation: FID, record: recordHex(ALL) }] }), { status: 200 });
  };
  const st = await federationStatuses({ nodes: ['https://bad.example', 'https://a.example', 'https://b.example'], census: [], verify: () => false, fetcher });
  assert.equal(st.get(FID).status, 'unverified', 'the bad seat\'s record does not verify');
  const w = wholeInvite(ONE);
  const urls = w ? readInvite(w).guardians.map((g) => g.url) : [];
  console.log(`  the fallback invite names: ${urls.join(', ') || '(none)'}`);
  assert.ok(!urls.some((u) => u.includes('evil.example')), 'no guardian url of an unverified record is joined through');
  assert.ok(!w || urls.includes(real(8)), 'the round\'s own guardian url is kept');
});

// the honest seats' records signed by the federation's guardians (the census), so their guardians are noted: a fallback must come out
const HEIGHT = 156036;
const seats = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
const census = seats.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 50000n, advert: { guardianOf: [{ federationId: id, guardianKey: n.guardianKey }] } }));
function signedHex(invite) {
  const r = buildFederationRecord({ federationId: id, networkId: new Uint8Array(32).fill(0x10), invite, nominal: 7, height: HEIGHT,
    guardians: census.map((e) => ({ peerKey: e.advert.guardianOf[0].guardianKey, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: 0, endpoint: '', bondSats: 50000n })), gone: [] });
  const digest = federationRecordId(r);
  return toHex(joinSignedRecord(encodeFederationRecord(r), seats.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(digest, n.secret) }))));
}

test('the guardian fallback names the guardians of the verified record, and none of an unsigned record that answered first', async () => {
  forgetGuardianInvites();
  const signed = signedHex(ALL);
  const fetcher = async (u) => {
    if (u.startsWith('https://bad.example')) return new Response(JSON.stringify({ federations: [{ federation: FID, record: recordHex(EVIL) }] }), { status: 200 });
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ federations: [{ federation: FID, record: signed }] }), { status: 200 });
  };
  const st = await federationStatuses({ nodes: ['https://bad.example', 'https://a.example', 'https://b.example'], census, guardianNodesOf: () => seats.map((n) => toHex(n.pubkey)),   // the stand-ins are its guardians here (kanban #8017)
   
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, fetcher });
  assert.equal(st.get(FID).status, 'OPEN', 'the honest record verifies');
  const w = wholeInvite(ONE);
  assert.ok(w, 'no fallback invite, though a verified record names six guardians more than the round\'s own');
  // the round's own url for peer 6 wins over the record's
  assert.deepEqual(readInvite(w).guardians.map((g) => g.url), [1, 2, 3, 4, 5, 6, 8].map(real));
});
