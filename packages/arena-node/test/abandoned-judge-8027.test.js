// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8027 (ruling 23643): a node's bond is judged only on a record of the federation's own guardians. Real records, signatures and judges; the census and the bonds are made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { federationRecords } from '../src/federation-records.js';
import { judgeAbandoned, verifyHaltRecord } from '../src/arbiter.js';
import { decideReturn, abandonedProofChecks } from '../src/hold-return.js';
import { encodeFederationRecord, buildFederationRecord, federationRecordId, joinSignedRecord, GONE, FEDERATION_STATUS, CAPACITY_BAND, capacityBandPoint } from '../../arena-protocol/src/federation-record.js';
import { encodeAbandonedProof, abandonedProofId } from '../../arena-protocol/src/abandoned-slash.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { abandonedSlashPoint, TAG } from '../../arena-protocol/src/constants.js';
import { guardianNodesOf, configKeysOf, KNOWN_GOOD_FEDERATIONS } from '../../arena-protocol/src/known-federations.js';
import { createTrustedGuardianKeys } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { inviteForGuardians } from '../src/invite.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const inviteId = (inv) => fromHex(String(inv).split(':')[1]);
const REAL = new Uint8Array(32).fill(0x37), MADE = new Uint8Array(32).fill(0x66);
const gk = (p, i) => Uint8Array.from([2, ...new Uint8Array(32).fill(p + i)]), KEYS = [0, 1, 2, 3, 4, 5, 6].map((i) => gk(0x60, i));
const mk = (b, fed, key) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret), fed, key }; };
const real = KEYS.map((k, i) => mk(0x01 + i, REAL, k)), evil = KEYS.map((k, i) => mk(0x90 + i, REAL, k)), lone = mk(0xa1, MADE, gk(0x40, 0)), outsider = mk(0xa2, MADE, gk(0x40, 2));
// a federation listed in the release, its real config keys; the nodes are made here
const [HELD] = Object.keys(KNOWN_GOOD_FEDERATIONS), HELD_ID = fromHex(HELD), held = configKeysOf(HELD).map((k, i) => mk(0xc1 + i, HELD_ID, fromHex(k)));
const ALL = [...real, ...evil, lone, outsider, ...held];
const listOf = (nodes) => (f) => (toHex(f) === toHex(REAL) ? nodes.map((n) => toHex(n.pubkey)) : null);
const LIST = listOf(real);
const nets = { testnet4: { id: NETWORK_ID_TESTNET4, from: abandonedSlashPoint('testnet4') }, regtest: { id: NETWORK_ID_REGTEST, from: abandonedSlashPoint('regtest') } };
const entry = (n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0xb0 + i), vout: 0, bondSats: 100000n, height: 120,
  advert: { nodePubkey: n.pubkey, operatorId: `op${i}`, bondScriptTemplateVersion: 3, bondMaturityHeight: 9000000, endpoint: `wss://s${i}.example`, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: n.fed, guardianKey: n.key }] } });
const census = ALL.map(entry);

// `accused` a node; `peer` the key the record lists for it; `spent` the bond's own spend is the row's proof (else a filed absence)
function world({ net = 'testnet4', fed = REAL, signers = real.slice(0, 5), accused = real[6], peer = accused.key, nominal = 7, spent = false, status = 'OPEN' } = {}) {
  const { id: networkId, from } = nets[net], since = from + 300, height = since + 6;
  const i = ALL.indexOf(accused), ref = new Uint8Array(32).fill(0xee);
  const bonds = census.map((e, j) => (spent && j === i ? { ...e, spentBy: { txid: toHex(ref), height: since } } : e));
  const bond = census[i];
  const left = { ...bond, txid: new Uint8Array(32).fill(0xcd) };       // a second output of the accused, still unspent: the one the proof names
  if (spent) bonds.push(left);
  const out = spent ? left : bond;
  const row = (n, k) => ({ nodePubkey: n.pubkey, peerKey: k, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, bondSats: 100000n, endpoint: '' });
  const guardians = [...signers.filter((n) => n !== accused).map((n) => row(n, n.key)), row(accused, peer)].sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const gone = [{ peerKey: peer, sinceHeight: since, kind: GONE.ABANDONED, proofRef: ref }];
  const b = buildFederationRecord({ federationId: fed, networkId, invite: `fed:${toHex(fed)}`, nominal: guardians.length, guardians, gone, height, reserveSats: 0n, ...(capacityBandPoint(net) !== null && height >= capacityBandPoint(net) ? { capacityBand: Object.keys(CAPACITY_BAND)[0] } : {}) });
  const body = { ...b, nominal, threshold: nominal - Math.floor((nominal - 1) / 3), ...(status === 'HALTED' ? { status: FEDERATION_STATUS.HALTED } : {}) }, rid = federationRecordId(body);
  const record = joinSignedRecord(encodeFederationRecord(body), signers.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(rid, n.secret) })).sort((a, c) => (toHex(a.nodePubkey) < toHex(c.nodePubkey) ? -1 : 1)));
  const bytes = encodeAbandonedProof({ federationId: fed, nodePubkey: accused.pubkey, proofRef: ref, txid: out.txid, vout: 0, record });
  return { networkId, from, since, height, bonds, bytes, record, accused, out, fed };
}
const judged = (w, nodesOf = LIST, more = {}) => judgeAbandoned({ proofBytes: w.bytes, census, bonds: w.bonds, networkId: w.networkId, inviteFederationId: inviteId, from: w.from, nodesOf, guardianKeys: KEYS, ...more });
const seat = (w, { keys = KEYS } = {}) => federationRecords({ round: { pubkey: real[0].pubkey, identity: { secret: real[0].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: false, why: 'none' }) },
  inviteFor: () => null, networkId: w.networkId, censusAt: async () => census, chainTip: async () => w.height + 34, bondsAt: async (at) => (w.startedAt && at < w.startedAt ? w.before : w.bonds), abandonedFrom: w.from, guardianKeysOf: async (f) => (f === toHex(REAL) ? keys : null), nodesOf: LIST });
const put = (s, w) => s.takeAbandonedProof(toHex(abandonedProofId(w.bytes)), w.bytes, inviteId);
async function both(w, verdict, why, keys = KEYS) {
  const v = judged(w, LIST, { guardianKeys: keys });
  assert.equal(v.slashed, verdict, v.why);
  if (why) assert.match(v.why, why);
  const s = seat(w, { keys });
  assert.equal((await s.abandonedVerdict(w.bytes, inviteId)).verdict, verdict);
  const r = await put(s, w);
  assert.equal(r.status, verdict === true ? 201 : 409, r.why);
  assert.equal(!!s.abandonedProof(toHex(abandonedProofId(w.bytes))), verdict === true);
}

test('one stranger with an invented federation: cannot say, not kept', async () => {
  await both(world({ fed: MADE, signers: [lone], peer: gk(0x40, 1), accused: real[6], nominal: 1, spent: true }), undefined, /no list of that federation/, null);
});
test('five strangers naming the genuine keys: cannot say, with and without the config keys', async () => {
  for (const [keys, why] of [[null, /holds no keys/], [KEYS, /own guardians/]]) await both(world({ signers: evil.slice(0, 5), spent: true }), undefined, why, keys);
});
test('the seven of a listed federation, the bond spent on the chain: slashed, kept - and cannot say where this node holds no keys of it (ruling 23927)', async () => {
  for (const signers of [real, real.slice(0, 5)]) {
    const w = world({ signers, spent: true });
    await both(w, undefined, /holds no keys of that federation/, null);
    for (const guardianKeys of [undefined, []]) assert.match(judged(w, LIST, { guardianKeys }).why, /holds no keys of that federation/);
    await both(w, true, null, KEYS);
  }
});
test('a filed absence, signed by the guardians themselves: cannot say', async () => {
  await both(world({ signers: real.slice(0, 6) }), undefined, /filed absence/);
});
test('the accused takes the federation out of its advert after it left: its advert at the record\'s height still counts (kanban #8028)', async () => {
  const w = world({ signers: real, spent: true });
  w.bonds = w.bonds.map((e) => (toHex(e.pubkey) === toHex(w.accused.pubkey) ? { ...e, advert: { ...e.advert, guardianOf: [] } } : e));
  await both(w, true, null);
});
test('a genuine record naming a node that is no guardian there by its own advert: cannot say', async () => {
  await both(world({ accused: outsider, peer: gk(0x60, 6), signers: real.slice(0, 5), spent: true }), undefined, /own advert/);
});
test('what was false stays false: a proof that does not read, and an output the node did not leave', () => {
  const w = world({ signers: real, spent: true });
  assert.equal(judged({ ...w, bytes: new Uint8Array(200) }).slashed, false);
  assert.equal(judged({ ...w, bonds: w.bonds.filter((b) => b.txid !== w.out.txid && toHex(b.txid) !== toHex(w.out.txid)) }).slashed, false);
});
// `w` once the named output is no output left: its slash started (the census reads the hold output as the bond), or it is spent
const ended = (w, how = { hold: { txid: 'dd'.repeat(32), vout: 0, height: w.height + 20 } }) => ({ ...w, startedAt: w.height + 20, before: w.bonds, bonds: w.bonds.map((b) => (b.txid === w.out.txid ? { ...b, ...how } : b)) });
test('a true abandonment, the proof handed in after its slash was started or the output spent: still kept', async () => {
  const w = world({ signers: real, spent: true });
  for (const after of [ended(w), ended(w, { spent: true }), ended(w, { spentBy: { txid: 'dd'.repeat(32), height: w.height + 20 } })]) {
    assert.deepEqual([judged(after).slashed, judged(after).ended], [false, true], judged(after).why);
    const s = seat(after);
    assert.equal((await s.abandonedVerdict(after.bytes, inviteId, after.startedAt - 1)).verdict, true);
    const r = await put(s, after);
    assert.equal(r.status, 201, r.why);
    assert.ok(s.abandonedProof(toHex(abandonedProofId(after.bytes))));
  }
});
test('a started output does not stand in for any other check: strangers, a filed absence, and an output of nobody are not kept', async () => {
  for (const [w, verdict] of [[world({ signers: evil.slice(0, 5), spent: true }), undefined], [world({ signers: real.slice(0, 6) }), undefined]]) {
    const after = ended(w), v = judged(after);
    assert.deepEqual([v.slashed, v.ended], [verdict, undefined], v.why);
    assert.equal((await put(seat(after), after)).status, 409);
  }
  const w = world({ signers: real, spent: true });
  const gone = { ...w, bonds: w.bonds.filter((b) => b.txid !== w.out.txid) };
  assert.deepEqual([judged(gone).slashed, judged(gone).ended], [false, undefined]);
  assert.equal((await put(seat(gone), gone)).status, 409);
});
test('a record that names a smaller federation than the pinned one: the pinned threshold still counts', async () => {
  // keys no more than the record lists, so that the pinned threshold is what refuses
  const few = (n) => [...KEYS.slice(0, n), KEYS[6]];
  for (const n of [1, 4]) await both(world({ signers: real.slice(0, n), nominal: 1, spent: true }), undefined, /own guardians/, few(n));
  await both(world({ signers: real.slice(0, 5), nominal: 1, spent: true }), true, null, few(5));
  for (const [n, ok] of [[1, false], [4, false], [5, true]]) {
    const w = world({ signers: real.slice(0, n), nominal: 1, status: 'HALTED' });
    const v = verifyHaltRecord(w.record, { fid: toHex(REAL), keys: [...KEYS.slice(0, n), KEYS[6]], census, tip: w.height + 1, networkId: w.networkId, inviteFederationId: inviteId, nodesOf: LIST });
    assert.equal(v.ok, ok, `${n}: ${v.why}`);
  }
});
test('regtest without a list judges as before; the accused must still name the federation', () => {
  const bare = (w) => judged(w, () => null, { guardianKeys: null }).slashed;
  assert.equal(bare(world({ net: 'regtest', fed: MADE, signers: [lone], accused: outsider, peer: outsider.key, nominal: 1, spent: true })), true);
  assert.equal(bare(world({ net: 'regtest', fed: MADE, signers: [lone], accused: real[6], peer: gk(0x40, 1), nominal: 1, spent: true })), undefined);
});
test('the list in the code is the one the judge reads without a stand-in', () => {
  const w = world({ signers: evil.slice(0, 5), spent: true });
  assert.equal(guardianNodesOf(REAL), null);
  assert.equal(judgeAbandoned({ proofBytes: w.bytes, census, bonds: w.bonds, networkId: w.networkId, inviteFederationId: inviteId, from: w.from }).slashed, undefined);
});

// the accused's own bond return on "cannot say": it waits while the proof can be fetched, and takes the bond back once nobody serves it
test('the accused\'s own return on a proof that gets no verdict', async () => {
  const w = world({ signers: evil.slice(0, 5), spent: true });
  const proofChecks = (bytes) => abandonedProofChecks({ bytes, nodePubkey: w.accused.pubkey, bond: { txid: w.out.txid, vout: 0 }, bonds: w.bonds, censusAt: async () => census, networkId: w.networkId, inviteFederationId: inviteId, from: w.from });
  const ask = (fetchProof) => decideReturn({ start: { proofId: taggedHash(TAG.slashProof, w.bytes) }, startHeight: 100, bondMaturity: 1000000, returnBlocks: 10, tip: 2000000, fetchProof, proofChecks });
  assert.equal((await ask(async () => w.bytes)).action, 'wait');
  assert.equal((await ask(async () => null)).action, 'return');
});

test('a halt record signed by five strangers naming the genuine keys does not start a liquidation; the genuine five do', () => {
  for (const [signers, ok] of [[evil.slice(0, 5), false], [real.slice(0, 5), true]]) {
    const w = world({ signers, status: 'HALTED' });
    const v = verifyHaltRecord(w.record, { fid: toHex(REAL), keys: KEYS, census, tip: w.height + 1, networkId: w.networkId, inviteFederationId: inviteId, nodesOf: LIST });
    assert.equal(v.ok, ok, v.why);
  }
});

test('a halt record of a federation with no list, five strangers naming its config keys: refused outside regtest, on regtest as before', () => {
  for (const [net, ok] of [['testnet4', false], ['regtest', true]]) {
    const w = world({ net, signers: evil.slice(0, 5), status: 'HALTED' });
    const check = (networkId) => verifyHaltRecord(w.record, { fid: toHex(REAL), keys: KEYS, census, tip: w.height + 1, networkId, inviteFederationId: inviteId, nodesOf: () => null });
    const v = check(w.networkId);
    assert.equal(v.ok, ok, `${net}: ${v.why}`);
    if (!ok) for (const id of [w.networkId, null]) assert.match(check(id).why, /no list of that federation/);
  }
});
test('the start check on an abandonment: without keys no verdict, with the federation\'s keys true (ruling 23927)', async () => {
  const w = world({ signers: real, spent: true });
  const check = (more) => abandonedProofChecks({ bytes: w.bytes, nodePubkey: w.accused.pubkey, bond: { txid: w.out.txid, vout: 0 }, bonds: w.bonds, censusAt: async () => census, networkId: w.networkId, inviteFederationId: inviteId, from: w.from, nodesOf: LIST, ...more });
  assert.equal(await check({}), undefined);
  assert.equal(await check({ keysFor: async () => null }), undefined);
  assert.equal(await check({ keysFor: async (f) => (f === toHex(REAL) ? KEYS : null) }), true);
});

test('a listed federation whose invite names only a guardian that is down: the judge holds its keys - guilty, kept; no list: cannot say', { timeout: 5000 }, async () => {
  const asked = [];
  const trusted = createTrustedGuardianKeys({ fetcher: (u) => { asked.push(u); return new Promise(() => {}); } });   // the guardian never answers
  const w = world({ fed: HELD_ID, signers: held.slice(0, 5), accused: held[6], spent: true });
  const s = federationRecords({ round: { pubkey: real[0].pubkey, identity: { secret: real[0].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: false, why: 'none' }) },
    inviteFor: () => inviteForGuardians(HELD_ID, [{ url: 'wss://g0.example', peer: 0 }]), networkId: w.networkId, censusAt: async () => census, chainTip: async () => w.height + 34, bondsAt: async () => w.bonds, abandonedFrom: w.from,
    guardianKeysOf: async (f, { invites }) => { const k = await trusted.of(f, invites); return k && k.map(fromHex); }, nodesOf: (f) => (toHex(f) === HELD ? held.map((n) => toHex(n.pubkey)) : null) });
  const v = await s.abandonedVerdict(w.bytes, inviteId);
  assert.equal(v.verdict, true, v.why);
  assert.equal((await put(s, w)).status, 201);
  assert.ok(asked.length, 'the down guardian was asked behind the verdict, and nobody waited for it');
  const other = world({ spent: true });
  assert.equal((await seat(other, { keys: null }).abandonedVerdict(other.bytes, inviteId)).verdict, undefined);
});

test('a listed federation: a kept record is judged with the held keys at the start, before any key was asked for', () => {
  const [genuine, forged] = [(n) => n.key, (n, i) => gk(0x50, i)].map((key) => world({ fed: HELD_ID, signers: held.slice(0, 5).map((n, i) => ({ ...n, key: key(n, i) })), accused: held[6], peer: key(held[6], 6), spent: true }));
  for (const [w, restored] of [[genuine, 1], [forged, 0]]) {
    const s = federationRecords({ round: { pubkey: real[0].pubkey, identity: { secret: real[0].secret }, db: { prepare: () => ({ all: () => [], get: () => ({ m: 0 }) }) } }, roster: { censusFor: () => ({ ok: true, entries: census }) },
      inviteFor: () => null, networkId: w.networkId, censusAt: async () => census, chainTip: async () => w.height + 34, store: { loadNow: () => [{ federation: HELD, record: toHex(w.record) }] },
      nodesOf: (f) => (toHex(f) === HELD ? held.map((n) => toHex(n.pubkey)) : null) });
    assert.equal(s.restoreNow(inviteId).restored, restored, restored ? 'signed by its guardians under the held keys' : 'signed by its guardian nodes, listing other keys');
  }
});

test('every listed federation holds one config key of 33 bytes for each of its guardians', () => {
  const listed = Object.entries(KNOWN_GOOD_FEDERATIONS).filter(([, f]) => f.guardianNodes);
  assert.equal(listed.length, 3);
  for (const [fid, f] of listed) {
    const keys = configKeysOf(fid) || [];
    assert.equal(keys.length, f.nominal, fid);
    assert.ok(keys.every((k) => /^0[23][0-9a-f]{64}$/.test(k)), fid);
    assert.equal(new Set(keys).size, f.nominal, fid);
  }
});
