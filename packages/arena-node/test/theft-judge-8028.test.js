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
const ask = async (t, bytes, keys = null) => {
  const s = seat(keys), judge = createProofJudge({ theft: (b, h) => s.theftVerdict(b, inviteId, h) });
  const v = await judge(bytes); let put; try { put = await s.takeTheftProof(toHex(theftProofId(bytes)), bytes, inviteId); } catch (e) { put = { threw: e.message }; }
  t.diagnostic(`verdict ${v.verdict} why ${v.why} | PUT ${JSON.stringify(put)}`); return v;
};
const trio = [0, 1, 2].map((i) => ({ ...evil[i], fed: MADE, key: gk(0x40, i) })), M4 = [0, 1, 2, 3].map((i) => gk(0x40, i));
test('#8022 theft: one stranger, his own federation, no keys here: a healthy bond is not slashed', async (t) => {
  assert.notEqual((await ask(t, proof({ fed: MADE, signers: [lone], peer: gk(0x40, 1), nominal: 1 }))).verdict, true); });
test('#8022 theft: three strangers, their own 4-guardian federation, this seat HOLDS its config keys: a healthy bond is not slashed', async (t) => {
  for (const [i, n] of trio.entries()) { const e = census.find((x) => x.pubkey === evil[i].pubkey); e.advert.guardianOf.push({ federationId: MADE, guardianKey: n.key }); }
  assert.notEqual((await ask(t, proof({ fed: MADE, signers: trio, peer: M4[3], nominal: 4 }), M4)).verdict, true); });
test('control: the same proof with a record that does not list the victim is refused', async (t) => {
  assert.equal((await ask(t, proof({ fed: MADE, signers: [lone], peer: gk(0x40, 1), nominal: 1, seats: false }))).verdict, false); });
test('control: the genuine federation, sessions of another one: refused', async (t) => {
  assert.equal((await ask(t, proof({ fed: REAL, signers: evil.slice(0, 5), peer: KEYS[6], nominal: 7 }))).verdict, false); });
// federationMatches binds the config's endpoints only (audit.rs:724): a config with the genuine endpoints and the stranger's broadcast keys has the GENUINE id
const sameEndpoints = async (i) => ({ ...(await verifySessions(i)), federationMatches: true, broadcastKeysHash: keysHash(M4) });
test('#8022 theft: the GENUINE record, a config of the same endpoints with a stranger\'s keys, this seat holds the config keys: a healthy bond is not slashed', async (t) => {
  const s = seat(null, sameEndpoints), bytes = proof({ fed: REAL, signers: real.slice(0, 6), peer: KEYS[6], nominal: 7 });
  const v = await createProofJudge({ theft: (b, h) => s.theftVerdict(b, inviteId, h) })(bytes), put = await s.takeTheftProof(toHex(theftProofId(bytes)), bytes, inviteId);
  t.diagnostic(`verdict ${v.verdict} why ${v.why} | PUT ${JSON.stringify(put)}`); assert.notEqual(v.verdict, true); });

// a listed federation outside regtest: its guardian nodes are held here, and the constant of broadcast-keys.js is set by the option
const LISTED = real.map((n) => toHex(n.pubkey));
const nodesOf = (f) => (toHex(f) === toHex(REAL) ? LISTED : null);
const main = (more = {}) => seat(null, async (i) => ({ ...(await verifySessions(i)), federationMatches: true }), { networkId: NETWORK_ID_TESTNET4, nodesOf, theftKeysProven: true, ...more });
const genuine = (more = {}) => proof({ fed: REAL, signers: real.slice(0, 6), peer: KEYS[6], nominal: 7, net: NETWORK_ID_TESTNET4, ...more });
const both = async (s, bytes) => ({ v: await s.theftVerdict(bytes, inviteId, null), put: await s.takeTheftProof(toHex(theftProofId(bytes)), bytes, inviteId) });
test('a true theft of a listed federation, its own keys, the accused\'s advert: judged true and kept', async () => {
  const { v, put } = await both(main(), genuine());
  assert.equal(v.verdict, true, v.why); assert.equal(put.status, 201, put.why);
});
test('the thief takes the federation out of its advert after the theft: its advert at the height of the newest record held here still counts, one the filer names does not', async () => {
  const without = census.map((e) => (e === bond ? { ...e, advert: { ...e.advert, guardianOf: [] } } : e)), bytes = genuine();
  const only = { bondsAt: async (h) => (h === HEIGHT ? census : without) };
  const none = await both(main(only), bytes);
  assert.equal(none.v.verdict, undefined, none.v.why); assert.equal(none.put.status, 409, none.put.why);
  const s = main({ ...only, store: { load: () => [{ federation: toHex(REAL), record: toHex(decodeTheftProof(bytes).record) }], save: () => {}, loadAt: () => [] } });
  await s.restore(inviteId); assert.equal(s.recordOf(toHex(REAL)).height, HEIGHT, 'fixture: the record is held');
  const { v, put } = await both(s, bytes);
  assert.equal(v.verdict, true, v.why); assert.equal(put.status, 201, put.why);
});
test('while the keys\' hash is not proven, outside regtest: no word and nothing kept', async () => {
  const { v, put } = await both(main({ theftKeysProven: false }), genuine());
  assert.equal(v.verdict, undefined, v.why); assert.equal(put.status, 409, put.why);
});
test('no keys of the federation at this seat: no word and not kept', async () => {
  const { v, put } = await both(main({ genuine: null }), genuine());
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
});
test('no hash from the tool: no word and not kept', async () => {
  const s = seat(null, async (i) => ({ ...(await verifySessions(i)), federationMatches: true, broadcastKeysHash: undefined }), { networkId: NETWORK_ID_TESTNET4, nodesOf, theftKeysProven: true });
  const { v, put } = await both(s, genuine());
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
});
test('the accused\'s advert does not name that federation with that key: no word and not kept', async () => {
  const own = bond.advert.guardianOf; bond.advert.guardianOf = [];
  try {
    const { v, put } = await both(main(), genuine());
    assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
  } finally { bond.advert.guardianOf = own; }
});
test('signers that are not the federation\'s guardian nodes do not count: no word and not kept', async () => {
  const { v, put } = await both(main(), genuine({ signers: evil.slice(0, 6) }));
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
});
test('a record that names a nominal of one, signed by one of its guardians: below the federation\'s threshold, no word and not kept', async () => {
  const { v, put } = await both(main(), genuine({ signers: real.slice(0, 1), nominal: 1 }));
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
});
test('no list of that federation\'s guardians, outside regtest: no word and not kept', async () => {
  const { v, put } = await both(main({ nodesOf: () => null }), genuine());
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.ok, true, put.why);
});

// a stranger's REAL federation of three own nodes and the victim, switched off at 310: every census seat truthfully observes the halt, his guardians see each other
async function haltCase() {
  for (const [i, n] of trio.entries()) {
    const e = census.find((x) => x.pubkey === evil[i].pubkey);
    if (!e.advert.guardianOf.some((g) => g.federationId === MADE)) e.advert.guardianOf.push({ federationId: MADE, guardianKey: n.key });
  }
  const HALT = 310;
  const rows = [...trio.map((n) => ({ n, k: n.key })), { n: victim, k: M4[3] }]
    .map(({ n, k }) => ({ nodePubkey: n.pubkey, peerKey: k, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, bondSats: 100000n, endpoint: '' })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const body = buildFederationRecord({ federationId: MADE, networkId: NETWORK_ID_REGTEST, invite: `fed:${toHex(MADE)}`, nominal: 4, guardians: rows, gone: [], height: HEIGHT, reserveSats: 0n });
  const id = federationRecordId(body);
  const record = joinSignedRecord(encodeFederationRecord(body), trio.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })).sort((a, c) => (toHex(a.nodePubkey) < toHex(c.nodePubkey) ? -1 : 1)));
  const observations = [...real, ...evil, lone].map((n, i) => signHaltObservation({ federationId: MADE, session: 40, firstHeight: HALT, height: HALT + 12 + i, answering: [], observer: n.pubkey }, (h) => schnorr.sign(h, n.secret)));
  const views = trio.map((n) => signGuardianHaltObservation({ federationId: MADE, session: 40, firstHeight: HALT, height: HALT + 15,
    peersSeen: trio.filter((x) => x !== n).map((x) => x.key), guardian: n.key }, (h) => schnorr.sign(h, n.secret)));
  const bytes = encodeHaltAbandonedProof({ federationId: MADE, nodePubkey: victim.pubkey, txid: bond.txid, vout: 0, record, observations, guardianObservations: views });
  const s = seat(M4, verifySessions, { roster: { censusFor: () => ({ ok: true, entries: census }) }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 120, networkId: NETWORK_ID_REGTEST } }),
    abandonBlocks: 10, chainTip: async () => 360, store: { load: () => [{ federation: toHex(MADE), record: toHex(record) }], save: () => {}, loadAt: () => [] } });
  await s.restore(inviteId);
  const v = await s.haltAbandonedVerdict(bytes, inviteId, null, () => 40, () => views);
  const put = await s.takeHaltAbandonedProof(toHex(haltAbandonedProofId(bytes)), bytes, inviteId);
  return { v, put };
}
test('a halt of a stranger\'s own federation that seats the victim: no word on the victim and nothing kept', async () => {
  const { v, put } = await haltCase();
  assert.equal(v.verdict, undefined, v.why); assert.notEqual(put.status, 201, put.why);
});
test('control: the same halt where the accused\'s own advert names that federation: judged and kept', async () => {
  const own = bond.advert.guardianOf; bond.advert.guardianOf = [...own, { federationId: MADE, guardianKey: M4[3] }];
  try {
    const { v, put } = await haltCase();
    assert.equal(v.verdict, true, v.why); assert.equal(put.status, 201, put.why);
  } finally { bond.advert.guardianOf = own; }
});
