// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4574 (wf20 c0-seat-custody-1): ONE SEAT OF SEVEN, BY ITS OWN UNSIGNED WORD, STOPS DEPOSITS AND THE DRAIN'S EVACUATION INTO A HEALTHY FEDERATION.
// federationStatuses takes `alarm` from any one seat's GET /federations row as it is sent (no state, no signature, no proof, no other seat):
// an object the seat's own code would never serve (state WITHDRAWN, no mark) is enough. The page then shows a theft accusation (alarmSays),
// refuses deposits, and safeFederation no longer moves a DRAINING federation's notes into its named, genuinely OPEN successor.
// Safe behaviour: an alarm one seat states without proof (and here even marked WITHDRAWN) does not override seven seats' signed OPEN record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationStatuses, safeFederation, alarmSays } from '../src/federations.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

test('one seat\'s unproven (even WITHDRAWN) alarm does not stop deposits or the evacuation into an OPEN successor', async () => {
  const FED = new Uint8Array(32).fill(0x37);
  const fid = Buffer.from(FED).toString('hex');
  const invite = inviteForGuardians(FED, [{ url: 'wss://g.example/', peer: 0 }]);
  const nodes = Array.from({ length: 7 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]) }; });
  const census = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(i), vout: 0, bondSats: 50000n, advert: { guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } }));
  const r = buildFederationRecord({ federationId: FED, networkId: new Uint8Array(32).fill(0x10), invite, nominal: 7, height: 156036,
    guardians: census.map((e) => ({ peerKey: e.advert.guardianOf[0].guardianKey, nodePubkey: e.pubkey, operatorId: '', bondTxid: e.txid, bondVout: 0, endpoint: '', bondSats: 50000n })), gone: [] });
  const id = federationRecordId(r);
  const hex = Buffer.from(joinSignedRecord(encodeFederationRecord(r), nodes.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))).toString('hex');
  const seats = Array.from({ length: 7 }, (_, i) => `https://seat${i}.example`);
  // seat 0 is the attacker: the same genuine record, plus an alarm object it made up (no signature, no proof; even WITHDRAWN)
  const fetcher = async (u) => {
    const row = { federation: fid, record: hex };
    if (String(u).startsWith(seats[0])) row.alarm = { kind: 'inflation', state: 'WITHDRAWN' };
    return new Response(JSON.stringify({ federations: [row] }), { status: 200 });
  };
  const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
  const all = await federationStatuses({ nodes: seats, census, verify, fetcher });
  const st = all.get(fid);
  // a well-formed RAISED mark from one seat (or two) of seven is still not enough; the same mark from three (f+1 of 3f+1) stops deposits
  const mark = { federation: fid, kind: 'unbacked-spend', txid: 'cd'.repeat(32), height: 156000, state: 'RAISED' };
  const by = (k) => async (u) => {
    const row = { federation: fid, record: hex };
    if (seats.slice(0, k).some((s) => String(u).startsWith(s))) row.alarm = mark;
    return new Response(JSON.stringify({ federations: [row] }), { status: 200 });
  };
  for (const k of [1, 2]) {
    const s = (await federationStatuses({ nodes: seats, census, verify, fetcher: by(k) })).get(fid);
    assert.equal(s.allows.deposit, true, `${k} seat(s) naming a mark do not stop deposits`);
    assert.equal(alarmSays(s), '');
  }
  const s3 = (await federationStatuses({ nodes: seats, census, verify, fetcher: by(3) })).get(fid);
  assert.equal(s3.allows.deposit, false, 'three of seven seats naming the same mark stop deposits');
  assert.equal(s3.alarm.seats, 3);
  assert.ok(alarmSays(s3));
  // a seat repeating its alarm over several rows of the federation counts once
  const rep = async (u) => {
    const row = { federation: fid, record: hex };
    const rows = String(u).startsWith(seats[0]) ? [{ ...row, alarm: mark }, { ...row, alarm: mark }, { ...row, alarm: mark }] : [row];
    return new Response(JSON.stringify({ federations: rows }), { status: 200 });
  };
  assert.equal((await federationStatuses({ nodes: seats, census, verify, fetcher: rep })).get(fid).allows.deposit, true, 'one seat counts once');
  assert.equal(st.status, 'OPEN', 'seven seats serve the guardians\' signed OPEN record');
  assert.equal(alarmSays(st), '', 'no theft accusation is shown on one seat\'s unproven word');
  assert.equal(st.allows.deposit, true, 'one seat\'s made-up alarm does not stop deposits into a federation all seven seats read OPEN');
  // the drain of an older federation names this one as its successor: its notes must be moved there
  const from = { federation: 'ab'.repeat(32), status: 'DRAINING', successorId: fid };
  const to = safeFederation(from, [st]);
  assert.ok(to && to.federation === fid, 'the DRAINING federation\'s notes still move into its OPEN successor');
});
