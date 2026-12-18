// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3801 (RULED 2026-11-26 on PR #95's open point 1 of #3743): the federation record body the guardians sign took a guardian's row
// from the first census entry under its node key, in census order. A stranger's own bond to that key, under another operator id, stands in
// the census with a body the node did not sign (census.js `nodeSigned` false), so it could set the row's bondTxid/vout, operatorId and
// guardianEndpoint - and, with no config keys, add a second row for the node and lift the record's nominal. On 2.0 (kanban #5109, RULED
// 2026-12-14 comment 14897) the rule is protocol 42's: where the body's census has 42 in force (version-in-force.js: the nodes listing it meet
// the census minimum and hold 80 % of the bonded capital) the body lists only entries the node signed; where 40 or 41 is in force it is
// today's, byte for byte. 1.9's gate (its protocol 34, SIGNED_GUARDIAN_HEIGHT) is carried as history and read by no 2.0 body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { splitSignedRecord, listsSignedGuardians, listsSignedGuardiansAt, SIGNED_GUARDIAN_HEIGHT } from '../../arena-protocol/src/federation-record.js';
import { versionInForce } from '../../arena-protocol/src/version-in-force.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../../arena-protocol/src/constants.js';
import { federationRecords, guardiansOf } from '../src/federation-records.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const FED = new Uint8Array(32).fill(0x37);
const NET = NETWORK_ID_REGTEST;
const HEIGHT = 156036;
const INVITE = `fed:${toHex(FED)}`;
const inviteFederationId = (inv) => fromHex(String(inv).split(':')[1]);

/** Seven guardian seats on one census; `stranger`: a bond to node 0's key under another operator id, unsigned, sorting first. `upTo`: the
 *  highest version every node lists (42: protocol 42 is in force at that census; 41: 41 is) */
function seven({ stranger = false, upTo = 42 } = {}) {
  const protocolVersions = SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v <= upTo);
  const nodes = Array.from({ length: 7 }, (_, i) => ({ secret: new Uint8Array(32).fill(i + 1) }));
  for (const [i, n] of nodes.entries()) { n.pubkey = schnorr.getPublicKey(n.secret); n.guardianKey = Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]); n.endpoint = `wss://seat-${i}.example`; }
  const entries = nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa0 + i), vout: 0, bondSats: 50000n, nodeSigned: true, roles: ['game', 'settlement'],
    advert: { protocolVersions, operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } }));
  if (stranger) {
    entries.unshift({ pubkey: nodes[0].pubkey, txid: new Uint8Array(32).fill(0x01), vout: 3, bondSats: 900000n, nodeSigned: false, roles: ['game', 'settlement'],
      advert: { protocolVersions, operatorId: 'stranger', endpoint: 'wss://stranger.example', guardianEndpoint: 'wss://stranger-guardian.example',
        guardianOf: [{ federationId: FED, guardianKey: nodes[0].guardianKey }] } });
  }
  const census = { ok: true, entries };
  const seats = nodes.map((n) => federationRecords({
    round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: HEIGHT, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, leavingAtMs: () => null,
    fetcher: async (url) => {
      const j = seats[nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')))];
      const u = new URL(url);
      const body = await j.mySignature(u.searchParams.get('federation'), null, u.searchParams.get('reserve'));
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    },
  }));
  return { nodes, census, seats };
}

/** The body the seven seats gather and keep: its bytes (hex) and its guardian rows. */
async function gathered(s) {
  const got = await s.seats[0].gather(FED, inviteFederationId);
  assert.equal(got.ok, true, got.why);
  const kept = s.seats[0].list();
  assert.equal(kept.length, 1);
  const { record, body } = splitSignedRecord(fromHex(kept[0].record));
  return { body: toHex(body), record };
}

const rowOf = (record, pubkey) => record.guardians.filter((g) => toHex(g.nodePubkey) === toHex(pubkey));

test('#3801/#5109 the fixture: 42 is in force at the census of seven nodes listing it, 41 where they list up to 41', () => {
  assert.equal(versionInForce(seven().census.entries, { network: 'regtest', versions: SUPPORTED_PROTOCOL_VERSIONS }).version, 42);
  assert.equal(versionInForce(seven({ upTo: 41 }).census.entries, { network: 'regtest', versions: SUPPORTED_PROTOCOL_VERSIONS }).version, 41);
  assert.equal(versionInForce(seven({ stranger: true }).census.entries, { network: 'regtest', versions: SUPPORTED_PROTOCOL_VERSIONS }).version, 42);
});

test('#3801/#5109 with 42 in force a stranger\'s unsigned bond to a guardian\'s key sets nothing in the record body', async () => {
  const s = seven({ stranger: true });
  const { record } = await gathered(s);
  const rows = rowOf(record, s.nodes[0].pubkey);
  assert.equal(rows.length, 1, 'one row for node 0, its own');
  assert.deepEqual([toHex(rows[0].bondTxid), rows[0].bondVout, rows[0].operatorId, rows[0].endpoint],
    [toHex(new Uint8Array(32).fill(0xa0)), 0, 'op0', 'wss://g0.example']);
  assert.equal(record.nominal, 7, 'the stranger adds no guardian to the nominal');
  assert.equal(record.guardians.length, 7);
});

test('#3801/#5109 with 41 in force (or 40) the body is today\'s, stranger row and all', async () => {
  const today = await gathered(seven({ stranger: true, upTo: 41 }));
  // today's body: the stranger's bond is a row of its own for node 0 (no config keys here), nominal 8
  assert.equal(today.record.nominal, 8);
  assert.equal(rowOf(today.record, seven().nodes[0].pubkey).length, 2);
  assert.ok(today.record.guardians.some((g) => g.operatorId === 'stranger' && g.endpoint === 'wss://stranger-guardian.example'));
  assert.equal((await gathered(seven({ stranger: true, upTo: 40 }))).body, today.body, '40 in force: the same bytes');
});

test('#3801/#5109 with no stranger bond the body is the same rows on both sides of 42', async () => {
  const before = await gathered(seven({ upTo: 41 }));
  const after = await gathered(seven());
  assert.deepEqual(after.record.guardians.map((g) => [toHex(g.nodePubkey), g.operatorId, toHex(g.bondTxid), g.bondVout, g.endpoint]),
    before.record.guardians.map((g) => [toHex(g.nodePubkey), g.operatorId, toHex(g.bondTxid), g.bondVout, g.endpoint]));
  assert.equal(after.record.nominal, before.record.nominal);
});

test('#3801 guardiansOf with the federation\'s config keys: the signed entry holds the key, not the stranger\'s', () => {
  const s = seven({ stranger: true });
  const keys = s.nodes.map((n) => n.guardianKey);
  const off = guardiansOf(s.census, FED, keys);
  assert.equal(rowOf({ guardians: off }, s.nodes[0].pubkey)[0].operatorId, 'stranger', 'today: the first entry in census order');
  const on = guardiansOf(s.census, FED, keys, null, true);
  assert.deepEqual(rowOf({ guardians: on }, s.nodes[0].pubkey).map((g) => [g.operatorId, g.endpoint, g.bondVout]), [['op0', 'wss://g0.example', 0]]);
  assert.equal(on.length, 7);
  // an entry without the mark counts as signed (as dialEntryOf reads it)
  const unmarked = { ok: true, entries: s.census.entries.map(({ nodeSigned, ...e }) => (nodeSigned === false ? { ...e, nodeSigned } : e)) };
  assert.equal(guardiansOf(unmarked, FED, keys, null, true).length, 7);
});

test('#5109 listsSignedGuardiansAt: 42 in force and on; never 40, 41 or none - and 1.9\'s height table is history, all null, read by no 2.0 body', () => {
  assert.equal(listsSignedGuardiansAt(42), true);
  assert.equal(listsSignedGuardiansAt(43), true);
  for (const v of [null, undefined, 34, 39, 40, 41]) assert.equal(listsSignedGuardiansAt(v), false, `version in force ${v}`);
  assert.deepEqual(SIGNED_GUARDIAN_HEIGHT, { mainnet: null, testnet4: null, regtest: null }, '1.9 names no height yet');
  assert.equal(listsSignedGuardians(NETWORK_ID_REGTEST, 1e9), false);
  assert.equal(listsSignedGuardians(NETWORK_ID_TESTNET4, 1e9), false);
});
