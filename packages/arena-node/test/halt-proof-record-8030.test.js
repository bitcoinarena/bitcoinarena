// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8030: the settlement of a failed federation reads only a record of its own guardians. The record a halt proof is checked against is held to the listed
// guardians and the pinned threshold, as a signed HALTED record is (#8027), so the spent sets are read from those guardians.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, federationRecordId, FEDERATION_STATUS, thresholdOf, splitSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { signHaltObservation, signGuardianHaltObservation, encodeHaltObservation, encodeGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { signSpentSet, encodeSpentSet } from '../../arena-protocol/src/spent-set.js';
import { liquidationFromSeats, haltProofFromSeats } from '../src/arbiter.js';
import { checkListedHaltRecord } from '../src/halt-proof-record.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { inviteForGuardians, readInvite } from '../src/invite.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x39), FID = toHex(FED);
const NET = new Uint8Array(32).fill(0x10);
const INVITE = inviteForGuardians(FED, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
const inviteFederationId = (inv) => fromHex(readInvite(inv).federationId);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const node = (i) => { const secret = new Uint8Array(32).fill(i); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const peerKey = (i) => Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]);
const guardians = Array.from({ length: 7 }, (_, i) => ({ ...node(i + 1), guardianKey: peerKey(i) }));
// five strangers whose adverts name five of the guardians' keys
const strangers = Array.from({ length: 5 }, (_, i) => ({ ...node(i + 21), guardianKey: peerKey(i) }));
const KEYS = guardians.map((g) => g.guardianKey);
const all = [...guardians, ...strangers];
const census = all.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0x20 + i), vout: 0, bondSats: 50000n,
  advert: { operatorId: `op${i}`, endpoint: `https://seat-${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } }));
const LIST = () => guardians.map((g) => toHex(g.pubkey));
const NO_LIST = () => null;
const row = (n) => ({ peerKey: n.guardianKey, nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' });
const body = (of, nominal = of.length) => ({ federationId: FED, networkId: NET, invite: INVITE, nominal, threshold: thresholdOf(nominal),
  guardians: of.map(row).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)), status: FEDERATION_STATUS.OPEN,
  successorId: new Uint8Array(32), gone: [], exposureCapSats: 0n, reserveSats: 0n, height: 600 });
const signed = (b, by) => { const id = federationRecordId(b); return toHex(joinSignedRecord(encodeFederationRecord(b), by.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })))); };
const GENUINE = signed(body(guardians), guardians);
const OTHER = signed(body(strangers), strangers);

// the genuine halt at session 28: the census observes it, guardians 0..3 still see each other
const S = 28;
const obs = all.map((s, i) => signHaltObservation({ federationId: FED, session: S, firstHeight: 909, height: 921 + i, answering: [], observer: s.pubkey }, (h) => schnorr.sign(h, s.secret)));
const gObs = [0, 1, 2, 3].map((i) => signGuardianHaltObservation({ federationId: FED, session: S, firstHeight: 909, height: 925, peersSeen: [0, 1, 2, 3].map((j) => guardians[j].guardianKey), guardian: guardians[i].guardianKey },
  (h) => schnorr.sign(h, guardians[i].secret)));
const censusSeats = all.map((n) => n.pubkey);
const said = Array.from({ length: 7 }, () => ({ observations: obs.map((o) => ({ observation: toHex(encodeHaltObservation(o)), signature: toHex(o.signature) })),
  guardianObservations: gObs.map((o) => ({ observation: toHex(encodeGuardianHaltObservation(o)), signature: toHex(o.signature) })) }));
// the proof a seat lists is the one it makes on the record it keeps
const proofIdOn = (record) => toHex(haltProofFromSeats({ said, record: splitSignedRecord(fromHex(record)).record, censusSeats, abandonBlocks: REGTEST_CLOCKS.abandonBlocks, verify }).proof.id);

// the genuine spent sets at session S name X; three strangers sign an empty set one session later
const X = new Uint8Array(33).fill(0x07);
const spent = (n, session, nonces) => { const c = signSpentSet({ federationId: FED, session, nonces, signer: n.pubkey }, (h) => schnorr.sign(h, n.secret)); return { spentSet: toHex(encodeSpentSet(c)), signature: toHex(c.signature) }; };
const copies = [...guardians.slice(0, 5).map((g) => spent(g, S, [X])), ...strangers.slice(0, 3).map((s) => spent(s, S + 1, []))];

const listing = (record) => ({ federation: FID, haltRecord: null, record, haltProof: { session: S, id: proofIdOn(record) }, spentSet: { copies } });
const rowsOf = (...records) => records.map(listing);
const times = (n, x) => Array.from({ length: n }, () => x);
const settle = (rows, { nodesOf = LIST, keys = KEYS } = {}) => liquidationFromSeats(FID, rows, { seatCount: 7, clocks: REGTEST_CLOCKS,
  verifyHalt: async () => ({ ok: false, why: 'no record' }),
  verifyHaltProof: async (r) => {
    const v = await checkListedHaltRecord(FID, r, { seatCount: 7, keysOf: async () => keys, censusAt: async () => ({ ok: true, entries: census }), inviteFederationId, networkId: NET, verify, nodesOf });
    if (!v.ok) return v;
    return haltProofFromSeats({ said, record: v.record, censusSeats, abandonBlocks: REGTEST_CLOCKS.abandonBlocks, verify });
  } });
const holds = (got) => (got.spentNonces || []).includes(toHex(X));
const measured = (name, got) => console.log(`  MEASURED #8030 ${name}:`, JSON.stringify({ ok: got.ok, holdsX: got.ok ? holds(got) : null, why: (got.why || '').slice(0, 220) }));

test('#8030 a record of strangers that most seats list settles nothing for a listed federation, and the genuine one a minority lists is not taken instead', async () => {
  const alone = await settle(rowsOf(...times(7, OTHER)));
  const most = await settle(rowsOf(...times(5, OTHER), ...times(2, GENUINE)));
  measured('all', alone); measured('most', most);
  for (const got of [alone, most]) {
    assert.equal(got.ok, false, `settled, X ${holds(got) ? 'in' : 'not in'} the spent set`);
    assert.match(got.why, /does not stand on its pinned guardians/);
  }
});

test('#8030 the genuine record most seats list is settled, and its guardians\' spent set counts', async () => {
  const got = await settle(rowsOf(...times(5, GENUINE), ...times(2, OTHER)));
  measured('genuine', got);
  assert.equal(got.ok, true, got.why);
  assert.equal(holds(got), true);
});

test('#8030 one body under several signature sets is counted as one, past a copy that does not stand', async () => {
  const b = body(guardians);
  const sets = [signed(b, guardians.slice(0, 4)), ...[0, 1, 2].map((i) => signed(b, guardians.slice(i, i + 5))), signed(b, guardians)];
  const got = await settle(rowsOf(...sets, ...times(2, OTHER)));
  measured('copies', got);
  assert.equal(got.ok, true, got.why);
  assert.equal(holds(got), true);
});

test('#8030 a listed federation needs its pinned threshold, whatever nominal the record and the held keys name', async () => {
  const one = signed(body(guardians.slice(0, 1)), guardians.slice(0, 1));
  const got = await settle(rowsOf(...times(5, one), ...times(2, GENUINE)), { keys: [KEYS[0]] });
  measured('one', got);
  assert.equal(got.ok, false);
  assert.match(got.why, /1 of its pinned guardians signed it, and this federation needs 5/);
});

test('#8030 a federation without a list: outside regtest no record is taken for it (kanban #8027), on regtest one stands on its own threshold and the held keys', async () => {
  for (const rows of [rowsOf(...times(5, GENUINE), ...times(2, OTHER)), rowsOf(...times(5, OTHER), ...times(2, GENUINE))]) {
    const got = await settle(rows, { nodesOf: NO_LIST });
    measured('unlisted', got);
    assert.equal(got.ok, false);
    assert.match(got.why, /no list of that federation/);
  }
  // five strangers who name five of its config keys: taken on regtest only
  for (const [network, ok] of [[NETWORK_ID_TESTNET4, false], [NETWORK_ID_REGTEST, true], [null, false]]) {
    const record = signed({ ...body(strangers), networkId: network || NETWORK_ID_TESTNET4 }, strangers);
    const v = await checkListedHaltRecord(FID, times(7, { record }), { seatCount: 7, keysOf: async () => KEYS, censusAt: async () => ({ ok: true, entries: census }), inviteFederationId, networkId: network, verify, nodesOf: NO_LIST });
    assert.equal(v.ok, ok, v.why);
    if (!ok) assert.match(v.why, /no list of that federation/);
  }
});

test('#8030 a record of another federation, listed under this one, settles nothing', async () => {
  const id = (b) => federationRecordId(b), b = { ...body(guardians), federationId: new Uint8Array(32).fill(0x3a) };
  const wrong = toHex(joinSignedRecord(encodeFederationRecord(b), guardians.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id(b), n.secret) }))));
  const v = await checkListedHaltRecord(FID, times(7, { record: wrong }), { seatCount: 7, keysOf: async () => KEYS, censusAt: async () => ({ ok: true, entries: census }),
    inviteFederationId: () => b.federationId, networkId: NET, verify, nodesOf: NO_LIST });
  assert.equal(v.ok, false); assert.match(v.why, /another federation's/);
});
