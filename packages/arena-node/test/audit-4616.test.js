// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4616 (audit wf20 d0-seat-gossip-2), fixed in founding-pressure.js: the founding-pressure reader (founding-pressure.js, §23A.3a) asks EVERY seat's
// GET /federation-records-at and takes each answer as sent: r.json() on the process fetch (no byte cap), every record string of every row kept,
// and for each one that merely DECODES with the right federation id and a height at or below trigger - 12 it reads the census AT THAT RECORD'S
// OWN, UNSIGNED HEIGHT (censusAt -> main.js chainCensusKept, a chain census derivation) before any signature is looked at. The #1818/#2339 rule
// for the /federations mirror (at most MIRROR_ROWS_PER_ANSWER rows, MIRROR_CENSUS_PER_ANSWER new heights per answer, the cheap guardian-list
// check first) was never brought here. And a census that cannot be read at such a made-up height THROWS out of pressureBondAt ("no draw yet"),
// uncached, on every try: one seat's junk record stops this seat's founding draw for good.
// Safe behaviour asserted: (1) one seat's answer of unsigned records at many heights costs a bounded number of census reads; (2) one seat's
// unsigned record at a height whose census is not read does not stop the draw while this seat holds a verified record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buildFederationRecord, encodeFederationRecord, federationRecordId, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { foundingPressureReader } from '../src/founding-pressure.js';
import { guardiansOf } from '../src/federation-records.js';
import { MIRROR_CENSUS_PER_PASS, MIRROR_CENSUS_PER_ANSWER } from '../src/federation-records.js';

const NET = new Uint8Array(32).fill(0x10);
const inviteFederationId = (inv) => Uint8Array.from(Buffer.from(String(inv).split(':')[1], 'hex'));
const nodes = (seedByte, n = 4) => Array.from({ length: n }, (_, i) => { const secret = new Uint8Array(32).fill(seedByte + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(seedByte + i)]) }; });
const A = { fid: new Uint8Array(32).fill(0xa1), nodes: nodes(0x11) };
const fidHex = toHex(A.fid);
const census = A.nodes.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xa1 + i), vout: 0, bondSats: 50000n,
  advert: { operatorId: `op-${i}`, endpoint: `wss://s${i}.example`, guardianEndpoint: `wss://g${i}.example`, guardianCapable: true, guardianOf: [{ federationId: A.fid, guardianKey: n.guardianKey }] } }));
const attacker = schnorr.getPublicKey(new Uint8Array(32).fill(0x77)), attackerSecret = new Uint8Array(32).fill(0x77);
function record({ height, reserveSats, signers = A.nodes, junk = false }) {
  const b = buildFederationRecord({ federationId: A.fid, networkId: NET, invite: `fed:${fidHex}`, nominal: 4, guardians: guardiansOf({ entries: census }, A.fid), height, reserveSats });
  const id = federationRecordId(b), bytes = encodeFederationRecord(b);
  const sigs = junk ? [{ nodePubkey: attacker, signature: schnorr.sign(id, attackerSecret) }] : signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }));
  return toHex(joinSignedRecord(bytes, sigs));
}
function reader({ held, answer, censusAt }) {
  return foundingPressureReader({ point: 0, bondMinGuardian: 50000n, inviteFederationId, networkId: NET, censusAt, seats: () => ['https://evil.example'],
    held: () => held, fetcher: async () => new Response(JSON.stringify({ records: answer.map((record) => ({ federation: fidHex, record })) })) });
}

test('wf20 d0-seat-gossip-2a: one seat\'s answer of unsigned records at made-up heights forces a census read per height (gap in #1818)', async () => {
  const heights = new Set();
  const censusAt = async (h) => { heights.add(h); return census; };
  const junk = Array.from({ length: 150 }, (_, i) => record({ height: 30 + i, reserveSats: 1n, junk: true }));
  const r = reader({ held: record({ height: 180, reserveSats: 80000n }), answer: junk, censusAt });
  const bond = await r({ height: 200, entries: census });
  console.log('  FACTS wf20-d0-2a:', JSON.stringify({ junkRows: junk.length, censusReadsAtDistinctHeights: heights.size, bond: String(bond) }));
  assert.ok(heights.size <= MIRROR_CENSUS_PER_PASS, `one seat's ${junk.length} unsigned records made this seat read the census at ${heights.size} heights `
    + `(the /federations mirror allows ${MIRROR_CENSUS_PER_PASS} a pass, #1818)`);
});

test('wf20 d0-seat-gossip-2b: one seat\'s unsigned record at a height with no census read stops the founding draw', async () => {
  const censusAt = async (h) => (h >= 100 ? census : null);   // this seat's chain reads hold the recent census, not one at a made-up old height
  const r = reader({ held: record({ height: 180, reserveSats: 80000n }), answer: [record({ height: 3, reserveSats: 1n, junk: true })], censusAt });
  let bond, threw = null;
  try { bond = await r({ height: 200, entries: census }); } catch (e) { threw = e.message; }
  console.log('  FACTS wf20-d0-2b:', JSON.stringify({ threw, bond: bond === undefined ? null : String(bond) }));
  assert.equal(threw, null, `one seat's unsigned record stopped the draw: ${threw}`);
  assert.equal(bond, 80000n, 'B*_net from the verified record this seat holds');
});

test('kanban #4616: records signed by their own made-up guardians at many heights cost one seat at most MIRROR_CENSUS_PER_ANSWER census reads', async () => {
  const sybils = nodes(0x55);
  const fake = sybils.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0x55 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `x-${i}`, endpoint: `wss://x${i}.example`, guardianEndpoint: `wss://y${i}.example`, guardianCapable: true, guardianOf: [{ federationId: A.fid, guardianKey: n.guardianKey }] } }));
  const selfSigned = (height) => {
    const b = buildFederationRecord({ federationId: A.fid, networkId: NET, invite: `fed:${fidHex}`, nominal: 4, guardians: guardiansOf({ entries: fake }, A.fid), height, reserveSats: 1n });
    const id = federationRecordId(b);
    return toHex(joinSignedRecord(encodeFederationRecord(b), sybils.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))));
  };
  const heights = new Set();
  const censusAt = async (h) => { heights.add(h); return census; };
  const r = reader({ held: record({ height: 180, reserveSats: 80000n }), answer: Array.from({ length: 40 }, (_, i) => selfSigned(100 + i)), censusAt });
  assert.equal(await r({ height: 200, entries: census }), 80000n, 'the sybils\' records do not verify against the census; the held one decides');
  assert.ok(heights.size <= 1 + MIRROR_CENSUS_PER_ANSWER, `one seat made this seat read ${heights.size} censuses`);
});
