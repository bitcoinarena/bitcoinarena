// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8017: of a federation the page knows only its own guardians' nodes sign a record that counts. Real functions, only the seats' answers are made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, splitSignedRecord, federationRecordId, FEDERATION_STATUS } from '../../arena-protocol/src/federation-record.js';
import { federationRecords } from '../src/federation-records.js';
import { inviteForGuardians } from '../src/invite.js';
import { federationStatuses, inviteFederationId, safeFederation, federationIsKnown } from '../../arena-client/src/federations.js';
import { KNOWN_GOOD_FEDERATIONS, guardianNodesOf as pinned, guardianCensus } from '../../arena-protocol/src/known-federations.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
const A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';
const NET = new Uint8Array(32).fill(0x10);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const mk = (b, i, keys) => { const secret = new Uint8Array(32).fill(b + i); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `wss://n${b + i}.example`, keys }; };
const gk = (p, i) => Uint8Array.from([2, ...new Uint8Array(32).fill(p + i)]);
const seven = [0, 1, 2, 3, 4, 5, 6];
const keysA = seven.map((i) => gk(0x60, i)), keysB = seven.map((i) => gk(0x70, i));
const real = seven.map((i) => mk(1, i, [keysA[i], keysB[i]]));
const evil = seven.map((i) => mk(0x90, i, [keysA[i], keysB[i]]));          // the author's own bonded nodes, naming the genuine PUBLIC guardian keys
const entries = (ns) => ns.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0x20 + i), vout: 0, bondSats: 50000n,
  advert: { operatorId: `op${n.endpoint}`, endpoint: n.endpoint, guardianEndpoint: n.endpoint, guardianOf: [{ federationId: fromHex(A), guardianKey: n.keys[0] }, { federationId: fromHex(B2), guardianKey: n.keys[1] }] } }));
const inviteOf = (f) => inviteForGuardians(fromHex(f), seven.map((i) => ({ peer: i, url: `wss://g${i}.example` })));
async function base() {
  const census = { ok: true, entries: entries(real) };
  const seats = real.map((n) => federationRecords({ round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 156036, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => inviteOf(A), networkId: NET, guardianKeysOf: async () => keysA, nodesOf, keysHeldOf: () => keysA.map(toHex),   // the seats' own lists of guardian nodes and of their keys name these ones here (kanban #8027)
    fetcher: async (url) => { const i = real.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:'))); if (i < 0) return new Response('no', { status: 404 });
      const u = new URL(url), b = await seats[i].mySignature(u.searchParams.get('federation'), null, u.searchParams.get('reserve')); return new Response(JSON.stringify(b), { status: b.ok ? 200 : 404 }); } }));
  const g = await seats[1].gather(fromHex(A), inviteFederationId); assert.equal(g.ok, true, g.why);
  return splitSignedRecord(fromHex(seats[1].list()[0].record)).record;
}
function record(g, fed, ns, status, { up = 0, succ = null, by = 7 } = {}) {
  const k = fed === A ? 0 : 1;
  const guardians = ns.map((n) => ({ peerKey: n.keys[k], nodePubkey: n.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const body = { ...g, federationId: fromHex(fed), invite: inviteOf(fed), guardians, gone: [], nominal: 7, threshold: 5, status: FEDERATION_STATUS[status], successorId: succ ? fromHex(succ) : new Uint8Array(32), height: g.height + up };
  const id = federationRecordId(body);
  return joinSignedRecord(encodeFederationRecord(body), [...ns].slice(0, by).map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1)));
}
const keyed = (f) => (f === A ? keysA : f === B2 ? keysB : null);
const nodesOf = () => real.map((n) => toHex(n.pubkey));   // as known-federations.js names the live ones
async function read(census, recs, guardianKeysOf, guardianNodesOf = nodesOf) {
  const list = recs.map(([f, r]) => ({ federation: f, record: toHex(r) }));
  return federationStatuses({ nodes: ['https://a.example', 'https://b.example', 'https://c.example'], census, verify, guardianKeysOf, guardianNodesOf, censusHeight: 156036, fetcher: async () => new Response(JSON.stringify({ federations: list }), { status: 200 }) });
}
for (const [how, keys] of [['with the config keys', keyed], ['without keys', null]]) for (const [what, list] of [['the author\'s list', evil], ['the whole list plus the strangers', [...real, ...evil]]])
  test(`#8017 ${what}, ${how}: A stays where it is`, async (t) => {
    const g = await base();
    const all = await read(entries(list), [[A, record(g, A, real, 'OPEN')], [A, record(g, A, evil, 'DRAINING', { up: 1, succ: B2, by: 5 })], [B2, record(g, B2, evil, 'OPEN', { up: 1 })]], keys);
    const st = all.get(A), to = safeFederation({ ...st, federation: A }, [...all.values()], { known: federationIsKnown });
    t.diagnostic(`A ${st.status} signers ${st.signers} why ${st.why || '-'} | target ${to ? to.federation.slice(0, 8) : 'none'}`);
    assert.notEqual(st.status, 'DRAINING'); assert.equal(to, null);
  });
test('control: genuine records alone, whole list, keys: OPEN, no move', async () => {
  const g = await base(); const st = (await read(entries(real), [[A, record(g, A, real, 'OPEN')]], keyed)).get(A);
  assert.equal(st.status, 'OPEN'); });
test('control: strangers not in the list, keys: their record is refused', async () => {
  const g = await base(); const st = (await read(entries(real), [[A, record(g, A, real, 'OPEN')], [A, record(g, A, evil, 'DRAINING', { up: 1, succ: B2 })]], keyed)).get(A);
  assert.equal(st.status, 'OPEN'); });
for (const [how, keys] of [['with the config keys', keyed], ['without keys', null]]) test(`#8017 strangers' OPEN above a genuine HALTED, ${how}: no deposit and no join`, async () => {
  const g = await base(); const st = (await read(entries([...real, ...evil]), [[A, record(g, A, real, 'HALTED')], [A, record(g, A, evil, 'OPEN', { up: 1, by: 5 })]], keys)).get(A);
  assert.equal(st.status, 'HALTED'); assert.equal(st.allows.deposit, false); assert.equal(st.allows.join, false); });
test('#8017 the genuine guardians alone move A to DRAINING, two of them gone', async () => {
  const g = await base(); const st = (await read(entries([...real.slice(2), ...evil]), [[A, record(g, A, real, 'DRAINING', { succ: B2 })]], keyed)).get(A);
  assert.equal(st.status, 'DRAINING'); assert.equal(st.signers, 5); });
test('#8017 every federation of the test network names at least its threshold of nodes; one without a list is read as before', () => {
  for (const [id, f] of Object.entries(KNOWN_GOOD_FEDERATIONS)) if (f.network === 'testnet4') {
    const nodes = pinned(id); assert.ok(nodes.length >= f.threshold && nodes.length <= f.nominal, f.name); assert.equal(new Set(nodes).size, nodes.length); for (const n of nodes) assert.match(n, /^[0-9a-f]{64}$/); assert.deepEqual(pinned(fromHex(id)), nodes); }
  const c = entries(real); assert.equal(guardianCensus('ab'.repeat(32), c), c); assert.equal(guardianCensus(A, c).length, 0); });
// kanban #8023: of a federation with a list, a record that stands decides alone - an unsigned word beside it holds nothing
const unsigned = (g, status) => record(g, A, real, status, { by: 0 });
test('#8023 listed, without keys, an unsigned HALTED beside the genuine OPEN: deposits stay on', async () => {
  const g = await base(); const st = (await read(entries(real), [[A, record(g, A, real, 'OPEN')], [A, unsigned(g, 'HALTED')]], null)).get(A);
  assert.equal(st.status, 'OPEN'); assert.equal(st.allows.deposit, true); assert.equal(st.allows.join, true); });
for (const [how, keys] of [['with the config keys', keyed], ['without keys', null]]) test(`#8023 listed, ${how}, a genuine HALTED: no deposit and no join`, async () => {
  const g = await base(); const st = (await read(entries(real), [[A, record(g, A, real, 'OPEN')], [A, record(g, A, real, 'HALTED', { up: 1 })]], keys)).get(A);
  assert.equal(st.status, 'HALTED'); assert.equal(st.allows.deposit, false); assert.equal(st.allows.join, false); });
// without a list: with the keys only a record that itself stands holds, without keys any record's word as before
const open = () => null;   // no list of the guardians' nodes
test('#8023 unlisted, with the config keys, strangers\' OPEN above a genuine HALTED: no deposit and no join', async () => {
  const g = await base(); const st = (await read(entries([...real, ...evil]), [[A, record(g, A, real, 'HALTED')], [A, record(g, A, evil, 'OPEN', { up: 1, by: 5 })]], keyed, open)).get(A);
  assert.equal(st.status, 'OPEN'); assert.equal(st.heldBy, 'HALTED'); assert.equal(st.allows.deposit, false); assert.equal(st.allows.join, false);
  assert.equal(st.allows.withdraw, true); assert.equal(st.allows.move, true); assert.match(st.why, /another record of this federation that stands says HALTED/); });
for (const [how, keys, on] of [['with the config keys', keyed, true], ['without keys', null, false]]) test(`#8023 unlisted, ${how}, an unsigned HALTED beside the genuine OPEN: deposit and join ${on ? 'on' : 'off'}`, async () => {
  const g = await base(); const st = (await read(entries(real), [[A, record(g, A, real, 'OPEN')], [A, unsigned(g, 'HALTED')]], keys, open)).get(A);
  assert.equal(st.status, 'OPEN'); assert.equal(st.allows.deposit, on); assert.equal(st.allows.join, on); });

// A REFUSED RECORD'S WORD OF A FEDERATION WITH A LIST (kanban #8017): it holds deposit and join exactly when f+1 of the listed nodes signed that
// record (3 of 7), and it is not older than the record that stands.
async function ask(recs, { keys = null, list = nodesOf, ns = real } = {}) {
  const l = recs.map((r) => ({ federation: A, record: toHex(r) }));
  const m = await federationStatuses({ nodes: ['https://a.example', 'https://b.example', 'https://c.example'], census: entries(ns), verify, guardianKeysOf: keys, guardianNodesOf: list, censusHeight: 156036,
    fetcher: async () => new Response(JSON.stringify({ federations: l }), { status: 200, headers: { 'content-type': 'application/json' } }) });
  return m.get(A);
}
const word = (s) => `${s.status} dep=${s.allows.deposit} join=${s.allows.join} wd=${s.allows.withdraw}`;
let g0; const genuine = async () => (g0 = g0 || await base());
const SIGNED = /its guardians signed a record that says \w+, which this page cannot check whole yet/;

for (const S of ['HALTED', 'CLOSED', 'CRITICAL']) test(`#8017 listed, no keys: a newer genuine ${S} above the height bound beside an older genuine OPEN holds deposit and join`, async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, real, S, { up: 2000 })]);
  assert.equal(word(s), 'OPEN dep=false join=false wd=true');
  assert.equal(s.heldBy, S); assert.match(s.why, SIGNED);
});
test('#8017 listed, no keys: a newer genuine HALTED by 5, one of them not in this census, beside an older OPEN by 7 holds', async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, real, 'HALTED', { up: 10, by: 5 })], { ns: real.slice(1) });
  assert.equal(s.status, 'OPEN'); assert.equal(s.allows.deposit, false); assert.equal(s.allows.join, false); assert.equal(s.heldBy, 'HALTED');
});
test('#8017 listed, with keys: a newer genuine HALTED above the height bound beside an older genuine OPEN holds', async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, real, 'HALTED', { up: 2000 })], { keys: keyed });
  assert.equal(word(s), 'OPEN dep=false join=false wd=true'); assert.match(s.why, SIGNED);
});
test('#8017 listed: a refused word of the same height as the standing record holds too', async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, real, 'HALTED', { by: 3 })]);
  assert.equal(word(s), 'OPEN dep=false join=false wd=true');
});
// F4 of the critic is a ruling, not a fault: without a list every standing restrictive word holds with the keys, also an old genuine one replayed.
test('ruling: keys, no list: an old genuine CRITICAL replayed beside the newer genuine OPEN holds deposit and join', async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN', { up: 20 }), record(await genuine(), A, real, 'CRITICAL')], { keys: keyed, list: () => null });
  assert.equal(word(s), 'OPEN dep=false join=false wd=true');
});
test('#8017 listed, no record stands: a stranger alone says HALTED, nothing is held', async () => {
  const s = await ask([record(await genuine(), A, evil, 'HALTED')], { ns: [...real, ...evil] });
  assert.equal(word(s), 'unverified dep=true join=true wd=true'); assert.equal(s.refusedSays, undefined);
});
test('#8017 listed, no record stands: three of its guardians signed HALTED, held; two only, nothing', async () => {
  const three = await ask([record(await genuine(), A, real, 'HALTED', { by: 3 })]);
  assert.equal(word(three), 'unverified dep=false join=false wd=true'); assert.equal(three.refusedSays, 'HALTED'); assert.match(three.why, SIGNED);
  const two = await ask([record(await genuine(), A, real, 'HALTED', { by: 2 })]);
  assert.equal(word(two), 'unverified dep=true join=true wd=true'); assert.equal(two.refusedSays, undefined);
});
test('#8017 listed: two listed signers only hold nothing beside the standing OPEN; five strangers hold nothing', async () => {
  const two = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, real, 'HALTED', { up: 10, by: 2 })]);
  assert.equal(word(two), 'OPEN dep=true join=true wd=true');
  const five = await ask([record(await genuine(), A, real, 'OPEN'), record(await genuine(), A, evil, 'HALTED', { up: 10, by: 5 })], { ns: [...real, ...evil] });
  assert.equal(word(five), 'OPEN dep=true join=true wd=true');
});
test('#8017 listed: an OLD genuine HALTED replayed under a newer genuine OPEN holds nothing', async () => {
  const s = await ask([record(await genuine(), A, real, 'OPEN', { up: 20 }), record(await genuine(), A, real, 'HALTED')]);
  assert.equal(word(s), 'OPEN dep=true join=true wd=true'); assert.equal(s.heldBy, undefined);
});
test('#8017 listed: one node\'s signature three times counts once, and a made-up signature under a listed key not at all', async () => {
  const two = splitSignedRecord(record(await genuine(), A, real, 'HALTED', { by: 2 }));
  const body = encodeFederationRecord(two.record);
  const third = real.map((n) => toHex(n.pubkey)).find((k) => !two.signatures.some((x) => toHex(x.nodePubkey) === k));
  for (const sigs of [[...two.signatures, two.signatures[0]], [...two.signatures, { nodePubkey: fromHex(third), signature: new Uint8Array(64).fill(1) }]]) {
    let bytes; try { bytes = joinSignedRecord(body, sigs); } catch { continue; }   // the codec refuses a doubled signer itself
    const s = await ask([bytes]);
    assert.equal(word(s), 'unverified dep=true join=true wd=true');
  }
});
test('#8017 listed: made-up HALTED records of five seats that answer first do not use up the reads the genuine word needs', async () => {
  const g = await genuine(), made = (i) => { const r = splitSignedRecord(record(g, A, real, 'HALTED', { up: 100 + i }));
    return joinSignedRecord(encodeFederationRecord(r.record), r.signatures.map((x) => ({ nodePubkey: x.nodePubkey, signature: new Uint8Array(64).fill(1) }))); };
  const read7 = async (honest) => {
    const m = await federationStatuses({ nodes: Array.from({ length: 7 }, (_, i) => `https://s${i}.example`), census: entries(real), guardianNodesOf: nodesOf, censusHeight: 156036, verify,
      fetcher: async (u) => { const i = Number(/s(\d)\./.exec(u)[1]); if (i > 4) await new Promise((r) => setTimeout(r, 30));
        const l = i > 4 ? honest : Array.from({ length: 4 }, (_, k) => made(i * 4 + k));
        return new Response(JSON.stringify({ federations: l.map((x) => ({ federation: A, record: toHex(x) })) }), { status: 200 }); } });
    return m.get(A); };
  const open = record(g, A, real, 'OPEN'), none = await read7([open]), held = await read7([open, record(g, A, real, 'HALTED', { up: 2000 })]);
  assert.equal(word(none), 'OPEN dep=true join=true wd=true', 'the made-up ones alone hold nothing');
  assert.equal(word(held), 'OPEN dep=false join=false wd=true'); assert.equal(held.heldBy, 'HALTED');
});
