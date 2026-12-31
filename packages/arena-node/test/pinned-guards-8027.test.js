// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8028: a proof of a theft counts only with the federation's own keys, on a record of its own guardians, of a node that says it guards there.
// Real functions; the census and the bonds are made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { createProofJudge } from '../src/proof-judge.js';
import { encodeFederationRecord, buildFederationRecord, federationRecordId, joinSignedRecord, GONE } from '../../arena-protocol/src/federation-record.js';
import { encodeTheftProof, theftProofId, decodeTheftProof } from '../../arena-protocol/src/theft-slash.js';
import { signHaltObservation, signGuardianHaltObservation } from '../../arena-protocol/src/halt-proof.js';
import { encodeHaltAbandonedProof, haltAbandonedProofId } from '../../arena-protocol/src/halt-abandoned-slash.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
const keysHash = (keys) => createHash('sha256').update(Buffer.concat([Buffer.from([keys.length]), ...keys.flatMap((k, i) => [Buffer.from([i]), Buffer.from(k)])])).digest('hex');
const inviteId = (inv) => fromHex(String(inv).split(':')[1]);
const REAL = new Uint8Array(32).fill(0x37), MADE = new Uint8Array(32).fill(0x66), SINCE = 300, HEIGHT = 306;
const gk = (p, i) => Uint8Array.from([2, ...new Uint8Array(32).fill(p + i)]), KEYS = [0, 1, 2, 3, 4, 5, 6].map((i) => gk(0x60, i));
const mk = (b, fed, key) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret), fed, key }; };
const real = KEYS.map((k, i) => mk(0x01 + i, REAL, k)), evil = KEYS.map((k, i) => mk(0x90 + i, REAL, k)), lone = mk(0xa1, MADE, gk(0x40, 0));
const entry = (n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xb0 + i), vout: 0, bondSats: 100000n, height: 120,
  advert: { nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000, endpoint: `wss://s${i}.example`, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: n.fed, guardianKey: n.key }] } });
const census = [...real, ...evil, lone].map(entry), victim = real[6], bond = census[6];
// the federation MADE is the stranger's own: its config and its signed sessions are his, so a true verifier finds what he signed: redeemed over issued at session 0
const verifySessions = async (i) => ({ federationMatches: i.federationId === toHex(MADE), sessions: 1, verified: 1, unverified: [], firstSession: 0, lastSession: 0, firstInflationSession: 0,
  cumulativeIssuedMsat: 0, cumulativeRedeemedMsat: 1000, signedPegOutTxids: [], outpointCreatedAt: null, coversHeight: 300, broadcastKeysHash: keysHash(i.federationId === toHex(MADE) ? M4 : KEYS) });
function proof({ fed, signers, peer, nominal, seats = true, net = NETWORK_ID_REGTEST }) {
  const row = (n, k) => ({ nodePubkey: n.pubkey, peerKey: k, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, bondSats: 100000n, endpoint: '' });
  const guardians = [...signers.map((n) => row(n, n.key)), ...(seats ? [row(victim, peer)] : [])].sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const b = buildFederationRecord({ federationId: fed, networkId: net, invite: `fed:${toHex(fed)}`, nominal: guardians.length, guardians, gone: [], height: HEIGHT, reserveSats: 0n });
  const body = { ...b, nominal, threshold: nominal - Math.floor((nominal - 1) / 3) }, id = federationRecordId(body);
  const record = joinSignedRecord(encodeFederationRecord(body), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })).sort((a, c) => (toHex(a.nodePubkey) < toHex(c.nodePubkey) ? -1 : 1)));
  return encodeTheftProof({ federationId: fed, nodePubkey: victim.pubkey, txid: bond.txid, vout: 0, mark: { kind: 'inflation', height: SINCE, session: 0 }, record, config: new Uint8Array([1]), firstSession: 0, sessions: [new Uint8Array([1])] });
}
const seat = (keys, sessionsBy = verifySessions, { genuine = KEYS, ...options } = {}) => federationRecords({ round: { pubkey: real[0].pubkey, identity: { secret: real[0].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: false, why: 'none' }) },
  inviteFor: () => null, networkId: NETWORK_ID_REGTEST, censusAt: async () => census, chainTip: async () => 340, bondsAt: async () => census, verifySessions: sessionsBy, guardianKeysOf: async (f) => (f === toHex(REAL) ? genuine : keys), ...options });
const M4 = [0, 1, 2, 3].map((i) => gk(0x40, i));
const LISTED = real.map((n) => toHex(n.pubkey));
const nodesOf = (f) => (toHex(f) === toHex(REAL) ? LISTED : null);
const main = (more = {}) => seat(null, async (i) => ({ ...(await verifySessions(i)), federationMatches: true }), { networkId: NETWORK_ID_TESTNET4, nodesOf, theftKeysProven: true, ...more });
const genuine = (more = {}) => proof({ fed: REAL, signers: real.slice(0, 6), peer: KEYS[6], nominal: 7, net: NETWORK_ID_TESTNET4, ...more });
const both = async (s, bytes) => ({ v: await s.theftVerdict(bytes, inviteId, null), put: await s.takeTheftProof(toHex(theftProofId(bytes)), bytes, inviteId) });
const say = (t, o) => t.diagnostic(JSON.stringify(o));
test('OWN 8028 A: a stranger\'s own federation this node has no list of, though the victim names it, outside regtest', async (t) => {
  const own = bond.advert.guardianOf; bond.advert.guardianOf = [...own, { federationId: MADE, guardianKey: gk(0x40, 1) }];
  try {
    const s = seat(null, verifySessions, { networkId: NETWORK_ID_TESTNET4, nodesOf });
    const { v, put } = await both(s, proof({ fed: MADE, signers: [lone], peer: gk(0x40, 1), nominal: 1, net: NETWORK_ID_TESTNET4 })); say(t, { v, put });
    assert.notEqual(v.verdict, true); assert.notEqual(put.status, 201);
  } finally { bond.advert.guardianOf = own; }
});
for (const [name, keys] of [['one key of the seven another', [...KEYS.slice(0, 6), gk(0x50, 0)]], ['the seven keys in another order', [...KEYS].reverse()], ['one key more', [...KEYS, gk(0x50, 0)]]])
  test(`OWN 8028 B: the genuine endpoints and record, ${name}`, async (t) => {
    const s = seat(null, async (i) => ({ ...(await verifySessions(i)), federationMatches: true, broadcastKeysHash: keysHash(keys) }), { networkId: NETWORK_ID_TESTNET4, nodesOf });
    const { v, put } = await both(s, genuine()); say(t, { v, put });
    assert.notEqual(v.verdict, true); assert.notEqual(put.status, 201);
  });
// a genuine halt of the listed federation: four guardians and the victim answered, two are silent
const HALT = 310, ANSWERED = [real[0], real[1], real[2], real[3], victim], SILENT = real[5];
function record({ signers, rows, height, gone = [], nominal = null }) {
  const g = rows.map(([n, k]) => ({ nodePubkey: n.pubkey, peerKey: k, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, bondSats: 100000n, endpoint: '' })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const body = buildFederationRecord({ federationId: REAL, networkId: NETWORK_ID_TESTNET4, invite: `fed:${toHex(REAL)}`, nominal: g.length, guardians: g, gone, height, reserveSats: 0n }), id0 = null;
  if (nominal) { body.nominal = nominal; body.threshold = nominal - Math.floor((nominal - 1) / 3); }
  const id = federationRecordId(body);
  return joinSignedRecord(encodeFederationRecord(body), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })).sort((a, c) => (toHex(a.nodePubkey) < toHex(c.nodePubkey) ? -1 : 1)));
}
const GENUINE = record({ signers: real.slice(0, 6), rows: real.map((n) => [n, n.key]), height: HEIGHT });
const FORGED = record({ signers: evil.slice(0, 6), rows: [...evil.slice(0, 6).map((n) => [n, n.key]), [victim, KEYS[6] && gk(0x50, 0)]], height: HEIGHT + 2 });
async function halted(accused, { kept, stored = [] }) {
  const observations = [...real, ...evil, lone].map((n, i) => signHaltObservation({ federationId: REAL, session: 40, firstHeight: HALT, height: HALT + 12 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
  const views = ANSWERED.map((n) => signGuardianHaltObservation({ federationId: REAL, session: 40, firstHeight: HALT, height: HALT + 15, peersSeen: ANSWERED.filter((x) => x !== n).map((x) => x.key), guardian: n.key }, (h) => schnorr.sign(h, n.secret)));
  const e = census.find((x) => x.pubkey === accused.pubkey);
  const bytes = encodeHaltAbandonedProof({ federationId: REAL, nodePubkey: accused.pubkey, txid: e.txid, vout: 0, record: GENUINE, observations, guardianObservations: views });
  const s = seat(null, verifySessions, { networkId: NETWORK_ID_TESTNET4, nodesOf, abandonedFrom: 1, genuine: null, roster: { censusFor: () => ({ ok: true, entries: census }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_TESTNET4 } }),
    abandonBlocks: 10, chainTip: async () => 360, store: { load: () => [{ federation: toHex(REAL), record: toHex(kept) }], save: () => {}, saveAt: () => {}, loadAt: () => stored.map((r) => ({ height: HEIGHT + 2, record: toHex(r) })) } });
  await s.restore(inviteId);
  const v = await s.haltAbandonedVerdict(bytes, inviteId, null, () => 40, () => views);
  return { v, put: await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(bytes)), bytes, inviteId), kept: s.recordOf(toHex(REAL))?.height ?? null };
}
test('OWN halt: a forged record in the stored history, the genuine one kept: the honest guardian who answered', async (t) => {
  const got = await halted(victim, { kept: GENUINE, stored: [FORGED] }); say(t, got); assert.notEqual(got.v.verdict, true); assert.notEqual(got.put.status, 201);
});
test('OWN halt: a forged record as the kept one of before the update, restored at the start', async (t) => {
  const got = await halted(victim, { kept: FORGED }); say(t, got); assert.notEqual(got.v.verdict, true); assert.notEqual(got.put.status, 201); assert.equal(got.kept, null);
});
test('RULE 4 halt: a guardian that is silent through a true halt stays guilty', async (t) => {
  const got = await halted(SILENT, { kept: GENUINE }); say(t, got); assert.equal(got.v.verdict, true); assert.equal(got.put.status, 201);
});
const LEFT = [{ peerKey: KEYS[6], sinceHeight: 301, kind: GONE.DEPARTED, proofRef: new Uint8Array(32).fill(0xee) }];
const LEFT_BY_STRANGERS = record({ signers: evil.slice(0, 6), rows: [...evil.slice(0, 6).map((n) => [n, n.key]), [victim, KEYS[6]]], height: HEIGHT + 2, gone: LEFT });
const LEFT_BY_ONE = record({ signers: real.slice(0, 1), rows: [[real[0], KEYS[0]], [victim, KEYS[6]]], height: HEIGHT + 2, gone: LEFT, nominal: 1 });
for (const [name, forged] of [['six strangers', LEFT_BY_STRANGERS], ['one guardian of the list, nominal one', LEFT_BY_ONE]]) {
  test(`OWN halt, he had left, by ${name}: in the stored history`, async (t) => { const got = await halted(victim, { kept: GENUINE, stored: [forged] }); say(t, got); assert.notEqual(got.v.verdict, true); assert.notEqual(got.put.status, 201); });
  test(`OWN halt, he had left, by ${name}: as the kept record`, async (t) => { const got = await halted(victim, { kept: forged }); say(t, got); assert.notEqual(got.v.verdict, true); assert.notEqual(got.put.status, 201); });
}

test('a listed federation: keys read elsewhere that differ are not used, a proof with them is not kept, one line says so', async (t) => {
  const said = [];
  t.mock.method(console, 'log', (l) => said.push(String(l)));
  const heldHere = () => KEYS.map((k) => toHex(k));
  const reads = [], guardianKeysOf = () => { const read = Promise.resolve(M4); reads.push(read); return read; };   // the keys read elsewhere
  const carrying = (keys) => async (i) => ({ ...(await verifySessions(i)), federationMatches: true, broadcastKeysHash: keysHash(keys) });
  const bytes = genuine();
  const other = seat(null, carrying(M4), { networkId: NETWORK_ID_TESTNET4, nodesOf, theftKeysProven: true, guardianKeysOf, keysHeldOf: heldHere });
  const no = await both(other, bytes);
  assert.equal(no.v.verdict, undefined, no.v.why);
  assert.equal(no.put.status, 409, no.put.why);
  const yes = await both(seat(null, carrying(KEYS), { networkId: NETWORK_ID_TESTNET4, nodesOf, theftKeysProven: true, guardianKeysOf, keysHeldOf: heldHere }), bytes);
  assert.equal(yes.put.status, 201, yes.put.why);
  assert.ok(reads.length, 'the keys were read elsewhere too');
  await Promise.all(reads);   // the line is written behind that read
  assert.equal(said.filter((l) => l.includes('differ from the ones held here')).length, 2, 'one line for each seat');
  assert.ok(!said.some((l) => [...KEYS, ...M4].some((k) => l.includes(toHex(k).slice(0, 16)))), 'no key in a line');
});
