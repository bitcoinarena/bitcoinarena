// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8022: a record signed by strangers whose adverts name the genuine guardian keys never becomes the record a node keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeFederationRecord, joinSignedRecord, splitSignedRecord, federationRecordId, FEDERATION_STATUS } from '../../arena-protocol/src/federation-record.js';
import { trustedGuardianKeys, createTrustedGuardianKeys, federationIdOfConfig, recordInviteSource, TGK_PER_SIGNER } from '../../arena-protocol/src/trusted-guardian-keys.js';
import { verifyHaltRecord } from '../src/arbiter.js';
import { federationRecords } from '../src/federation-records.js';
import { createGuardianKeysOf } from '../src/federation-endpoints.js';
import { createLiquidations } from '../src/liquidations.js';
import { foundingPressureReader } from '../src/founding-pressure.js';
import { inviteForGuardians, readInvite } from '../src/invite.js';
import { federationStatuses, inviteFederationId } from '../../arena-client/src/federations.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const NET = new Uint8Array(32).fill(0x10);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const URLS = Array.from({ length: 7 }, (_, i) => `wss://g${i}.example/guardian`);
const configOf = (urls, keys) => ({ global: {
  api_endpoints: Object.fromEntries(urls.map((url, i) => [String(i), { url, name: `node-${i + 1}` }])),
  broadcast_public_keys: Object.fromEntries(keys.map((k, i) => [String(i), toHex(k)])),
  consensus_version: { major: 2, minor: 1 }, meta: {} }, modules: {} });
const KEYS = Array.from({ length: 7 }, (_, i) => Uint8Array.from([2, ...new Uint8Array(32).fill(0x60 + i)]));
const CONFIG = configOf(URLS, KEYS);
const FID = federationIdOfConfig(CONFIG);
const FED = fromHex(FID);
const INVITE = inviteForGuardians(FED, URLS.map((url, peer) => ({ url, peer })));
/** A guardian API: `answers` url -> config (or nothing: it does not answer). */
const apiOf = (answers) => async (url) => { if (!(url in answers)) throw new Error(`${url}: down`); return structuredClone(answers[url]); };
const genuineApi = () => apiOf(Object.fromEntries(URLS.map((u) => [u, CONFIG])));

async function world({ listed = false } = {}) {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ secret: new Uint8Array(32).fill(i + 1) }));
  for (const [i, n] of nodes.entries()) { n.pubkey = schnorr.getPublicKey(n.secret); n.guardianKey = KEYS[i]; n.endpoint = `wss://seat-${i}.example`; }
  const strangers = Array.from({ length: 8 }, (_, i) => { const secret = new Uint8Array(32).fill(0x90 + i); return { secret, pubkey: schnorr.getPublicKey(secret), guardianKey: Uint8Array.from([3, ...new Uint8Array(32).fill(0xc0 + i)]), endpoint: `wss://sybil-${i}.example` }; });
  const all = [...nodes, ...strangers];
  const census = { ok: true, entries: all.map((n, i) => ({ pubkey: n.pubkey, txid: new Uint8Array(32).fill(0x20 + i), vout: 0, bondSats: 50000n,
    advert: { operatorId: `op${i}`, endpoint: n.endpoint, guardianEndpoint: `wss://g${i}.example`, guardianOf: [{ federationId: FED, guardianKey: n.guardianKey }] } })) };
  const seats = nodes.map((n) => federationRecords({
    round: { pubkey: n.pubkey, identity: { secret: n.secret } }, newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 156036, networkId: NET } }),
    roster: { censusFor: () => census }, inviteFor: () => INVITE, networkId: NET, guardianKeysOf: async () => KEYS,
    ...(listed ? { nodesOf: () => nodes.map((n) => toHex(n.pubkey)) } : {}),
    fetcher: async (url) => {
      const i = nodes.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')));
      if (i < 0) return new Response('no', { status: 404 });
      const u = new URL(url);
      const body = await seats[i].mySignature(u.searchParams.get('federation'), null, u.searchParams.get('reserve'));
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    },
  }));
  assert.equal((await seats[1].gather(FED, inviteFederationId)).ok, true);
  const genuine = splitSignedRecord(fromHex(seats[1].list()[0].record)).record;
  const sign = (body, by) => { const id = federationRecordId(body); return joinSignedRecord(encodeFederationRecord(body), by.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))); };
  // #045: the genuine HALTED record signed by 5 of its 7 (its threshold)
  const halted5 = sign({ ...genuine, status: FEDERATION_STATUS.HALTED, height: genuine.height + 6 }, nodes.slice(0, 5));
  const fake = Array.from({ length: 3 }, (_, i) => schnorr.getPublicKey(new Uint8Array(32).fill(0xe0 + i)));
  const rows = [...strangers.map((s) => ({ peerKey: s.guardianKey, nodePubkey: s.pubkey })), ...fake.map((k, i) => ({ peerKey: Uint8Array.from([3, ...new Uint8Array(32).fill(0xf0 + i)]), nodePubkey: k }))]
    .map((g) => ({ ...g, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const sybil = sign({ ...genuine, nominal: 11, threshold: 8, guardians: rows, gone: [], status: FEDERATION_STATUS.OPEN, successorId: new Uint8Array(32), height: genuine.height + 7 }, strangers);
  const own = (k, status, up) => {
    const by = strangers.slice(0, k);
    const r2 = by.map((s) => ({ peerKey: s.guardianKey, nodePubkey: s.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' })).sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
    return sign({ ...genuine, nominal: k, threshold: k - Math.floor((k - 1) / 3), guardians: r2, gone: [], status: FEDERATION_STATUS[status], successorId: new Uint8Array(32), height: genuine.height + up }, by);
  };
  const open7 = sign({ ...genuine, status: FEDERATION_STATUS.OPEN }, nodes);
  return { nodes, strangers, all, census, seats, genuine, halted5, sybil, own, open7 };
}

/** A mirror seat that names no invite and holds no config: keys only through the trusted fetch (`api`), or none at all. */
function mirrorSeat(w, n, serve, api = null, state = { pass: 1 }, store = null) {
  const me = { secret: new Uint8Array(32).fill(0x50 + n) }; me.pubkey = schnorr.getPublicKey(me.secret);
  const guardianKeysOf = api ? createGuardianKeysOf({ dirs: () => [], trusted: createTrustedGuardianKeys({ fetcher: api, timeoutMs: 500 }) }) : null;
  const o = federationRecords({ round: { pubkey: me.pubkey, identity: { secret: me.secret } },
    newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 156036, networkId: NET } }),
    roster: { censusFor: () => w.census }, inviteFor: () => null, networkId: NET, chainTip: async () => w.genuine.height + 100,
    ...(guardianKeysOf ? { guardianKeysOf } : {}), ...(store ? { store } : {}),
    fetcher: async (url) => {
      const i = w.all.findIndex((m) => url.startsWith(m.endpoint.replace('wss:', 'https:')));
      if (i < 0 || !url.endsWith('/federations')) return new Response('no', { status: 404 });
      return new Response(JSON.stringify({ federations: serve(i, state.pass).map((b) => ({ federation: FID, record: toHex(b) })) }), { status: 200 });
    },
    censusAt: async () => w.census.entries, nodesOf: w.unlisted ? () => null : (f) => ((typeof f === 'string' ? f : toHex(f)).toLowerCase() === FID ? w.nodes.map((n) => toHex(n.pubkey)) : null) });
  return { o, guardianKeysOf, state };
}

const five = async () => {
  const w = await world();
  for (let i = 0; i < 5; i++) w.census.entries[7 + i].advert.guardianOf = [{ federationId: FED, guardianKey: KEYS[i] }];   // the strangers' own word
  w.census.entries = [...w.census.entries.slice(7), ...w.census.entries.slice(0, 7)];   // the strangers stand first in the census
  const by = w.strangers.slice(0, 5);
  const rows = KEYS.map((peerKey, i) => ({ peerKey, nodePubkey: i < 5 ? by[i].pubkey : w.nodes[i].pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' }))
    .sort((a, b) => (toHex(a.nodePubkey) < toHex(b.nodePubkey) ? -1 : 1));
  const sign = (body, who) => { const id = federationRecordId(body); return joinSignedRecord(encodeFederationRecord(body), who.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))); };
  const forged = (st) => sign({ ...w.genuine, nominal: 7, threshold: 5, guardians: rows, gone: [], status: FEDERATION_STATUS[st], height: w.genuine.height + 7 }, by);
  const real = (st, up = 0) => sign({ ...w.genuine, status: FEDERATION_STATUS[st], height: w.genuine.height + up }, w.nodes);
  return { w, forged, real };
};
async function passes(w, genuine, forged) {
  let handed = 0;
  const s = mirrorSeat(w, 1, (i, p) => { if (i >= 7 && p > 1 && forged) handed++; return i < 7 ? [genuine] : p > 1 && forged ? [forged] : []; }, genuineApi());
  await s.o.gatherAll(inviteFederationId);
  const first = s.o.recordOf(FID); assert.ok(first, 'pass 1 keeps the genuine record');
  assert.equal(toHex(first.bytes), toHex(genuine));
  s.state.pass = 2; await s.o.gatherAll(inviteFederationId);
  if (forged) console.log(`HANDED ${handed}`);
  return s.o;
}
const strangersSeated = (o, w) => (o.seatedGuardians(FID) || []).map(toHex).filter((k) => w.strangers.some((x) => toHex(x.pubkey) === k)).length;
for (const st of ['DRAINING', 'HALTED', 'CLOSED']) test(`#8022 five strangers' ${st} record over a genuine OPEN one is not kept`, async () => {
  const { w, forged, real } = await five();
  const o = await passes(w, real('OPEN'), forged(st));
  assert.deepEqual({ status: o.recordOf(FID).status, draining: o.draining(FID), halt: !!o.haltOf(FID), strangersSeated: strangersSeated(o, w) }, { status: 'OPEN', draining: null, halt: false, strangersSeated: 0 });
});
test('#8022 five strangers\' OPEN record over a genuine HALTED one is not kept', async () => {
  const { w, forged, real } = await five();
  const o = await passes(w, real('HALTED'), forged('OPEN'));
  assert.deepEqual({ status: o.recordOf(FID).status, draining: o.draining(FID), halt: !!o.haltOf(FID), strangersSeated: strangersSeated(o, w) }, { status: 'HALTED', draining: 'HALTED', halt: true, strangersSeated: 0 });
});
test('#8022 control: the guardians\' own DRAINING record is kept', async () => {
  const { w, real } = await five();
  const o = await passes(w, real('DRAINING', 1), null);
  assert.equal(o.draining(FID), 'DRAINING');
});

/** The store as the seat keeps it: one history row per height, the first body stays unless the caller replaces it. */
function memoryStore() {
  const hist = new Map(), kept = new Map(), writes = [];
  return { hist, writes, load: () => [...kept.values()], save: (f, r) => { kept.set(f, { federation: f, record: r }); },
    saveAt: (f, h, r, replace) => { const k = `${f}:${h}`; writes.push({ height: h, record: r, replace: !!replace }); if (replace || !hist.has(k)) hist.set(k, { federation: f, height: h, record: r }); },
    loadAt: (f) => [...hist.values()].filter((x) => x.federation === f).sort((a, b) => a.height - b.height).map(({ height, record }) => ({ height, record })) };
}

test('#8022 a forged row of the store gives way to the genuine record of its height, and stays gone after a restart', async () => {
  const { w, forged, real } = await five();
  const store = memoryStore(), bad = real('HALTED', 7), up = w.genuine.height + 7;
  store.saveAt(FID, up, toHex(forged('HALTED')));   // saved before the cure: the strangers signed it
  const serve = (i) => (i < 7 ? [bad] : []);
  const first = mirrorSeat(w, 1, serve, genuineApi(), undefined, store);
  await first.o.gatherAll(inviteFederationId);
  assert.equal(toHex(first.o.recordOf(FID).bytes), toHex(bad), 'the genuine record of that height arrived');
  const second = mirrorSeat(w, 1, serve, genuineApi(), undefined, store);
  const read = second.o.recordAt(FID, up);
  assert.equal(read && read.__hex, toHex(bad));
  // a row that counts is never replaced
  await first.o.gatherAll(inviteFederationId);
  assert.equal(store.writes.filter((x) => x.replace).length, 1);
  assert.equal(store.hist.get(`${FID}:${up}`).record, toHex(bad));
});

test('#8022 the start of a halted run is still found after a restart (#1578)', async () => {
  const { w, forged, real } = await five();
  const store = memoryStore();
  store.saveAt(FID, w.genuine.height + 3, toHex(forged('OPEN')));   // a stranger's row below the run does not cut it
  const state = { pass: 1 };
  const first = mirrorSeat(w, 1, (i) => (i < 7 ? [real('HALTED', state.pass === 1 ? 1 : 12)] : []), genuineApi(), state, store);
  await first.o.gatherAll(inviteFederationId);
  state.pass = 2; await first.o.gatherAll(inviteFederationId);
  const second = mirrorSeat(w, 1, () => [], genuineApi(), undefined, store);
  await second.o.restore(inviteFederationId);
  assert.equal(second.o.haltOf(FID) && second.o.haltOf(FID).height, w.genuine.height + 1);
});

test('#8022 three strangers standing first in the census: the genuine gather still signs', async () => {
  const w = await world({ listed: true });
  for (let i = 0; i < 3; i++) w.census.entries[7 + i].advert.guardianOf = [{ federationId: FED, guardianKey: KEYS[i] }];
  w.census.entries = [...w.census.entries.slice(7), ...w.census.entries.slice(0, 7)];
  const got = await w.seats[2].gather(FED, inviteFederationId);
  assert.equal(got.ok, true, got.why);
  const rows = splitSignedRecord(fromHex(w.seats[2].list()[0].record)).record.guardians.map((g) => toHex(g.nodePubkey));
  assert.deepEqual(rows.sort(), w.nodes.map((n) => toHex(n.pubkey)).sort());
});

test('#8022 one stranger\'s record moves nothing in the founding pressure', async () => {
  const w = await world();
  const x = w.strangers[0];
  const nodesOf = () => w.nodes.map((n) => toHex(n.pubkey));
  const full = { ...w.genuine, reserveSats: w.genuine.exposureCapSats, ...(w.genuine.playerReserveSats !== undefined ? { playerReserveSats: w.genuine.exposureCapSats } : {}) };
  const sign = (body, by) => { const id = federationRecordId(body); return joinSignedRecord(encodeFederationRecord(body), by.map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))); };
  const mine = toHex(sign(full, w.nodes));
  const lone = toHex(sign({ ...full, nominal: 1, threshold: 1, gone: [], status: FEDERATION_STATUS.HALTED, height: w.genuine.height + 9,
    guardians: [{ peerKey: x.guardianKey, nodePubkey: x.pubkey, operatorId: '', bondTxid: new Uint8Array(32), bondVout: 0, endpoint: '' }] }, [x]));
  const read = (served) => foundingPressureReader({ point: 0, bondMinGuardian: 50000n, held: () => mine, seats: () => ['https://s.example'], censusAt: async () => w.census.entries,
    inviteFederationId, networkId: NET, verify, nodesOf,
    fetcher: async () => new Response(JSON.stringify({ records: served.map((record) => ({ federation: FID, record })) }), { status: 200 }) })({ height: w.genuine.height + 100, entries: w.census.entries });
  const alone = await read([]);
  assert.ok(alone, 'the genuine record alone is under pressure');
  assert.equal(await read([lone]), alone);
});

// A federation WITHOUT a list, with its config's keys (ruled 2026-12-30): those named in the kept record open it again, nobody else.
const unlisted = async () => { const x = await five(); x.w.unlisted = true;
  const by = (st, up, k) => { const body = { ...x.w.genuine, status: FEDERATION_STATUS[st], height: x.w.genuine.height + up }, id = federationRecordId(body);
    return joinSignedRecord(encodeFederationRecord(body), x.w.nodes.slice(0, k).map((n) => ({ nodePubkey: n.pubkey, signature: schnorr.sign(id, n.secret) }))); };
  return { ...x, by }; };
async function over(w, kept, next) {
  // its own nodes first in the census
  w.census.entries = [...w.census.entries.slice(-7), ...w.census.entries.slice(0, -7)];
  const s = mirrorSeat(w, 2, () => [kept], genuineApi());
  await s.o.gatherAll(inviteFederationId); assert.equal(toHex(s.o.recordOf(FID).bytes), toHex(kept), 'pass 1 keeps the closing record');
  const t = mirrorSeat(w, 2, (i, p) => (p === 1 ? [kept] : [next]), genuineApi());
  await t.o.gatherAll(inviteFederationId); t.state.pass = 2; await t.o.gatherAll(inviteFederationId);
  return t.o;
}
for (const st of ['HALTED', 'DRAINING', 'CRITICAL']) test(`#8022 no list: five strangers' OPEN over a kept ${st} is held beside it`, async () => {
  const { w, forged, by } = await unlisted();
  const o = await over(w, by(st, 0, 7), forged('OPEN'));
  assert.equal(o.recordOf(FID).status, st); assert.equal(o.draining(FID), st); assert.equal(!!o.haltOf(FID), st === 'HALTED'); assert.equal(o.besideOf(FID).status, 'OPEN');
});
test('#8022 no list: the OPEN of five of the seven that halted it is believed', async () => {
  const { w, by } = await unlisted();
  const o = await over(w, by('HALTED', 0, 7), by('OPEN', 6, 5));
  assert.equal(o.recordOf(FID).status, 'OPEN'); assert.equal(o.haltOf(FID), null); assert.equal(o.draining(FID), null);
});
