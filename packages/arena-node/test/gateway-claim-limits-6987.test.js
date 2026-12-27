// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6987: a gateway claim is kept with its signed fields and up to 64 KB, as a liquidity provider's is; a guardian's own watch keeps the held lock beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createGatewayWatch } from '../src/gateway-watch.js';
import { readSeatedGateways } from '../src/seated-gateways.js';
import * as GC from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

const fid = 'f0'.repeat(32), verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secret = new Uint8Array(32).fill(1), node = toHex(schnorr.getPublicKey(secret)), LOCK = { federationId: fid, epoch: 9, outpoint: `${'11'.repeat(32)}:0`, reads: [{ node: '22'.repeat(32), signature: 'ab' }] };
const claim = (over = {}) => GC.signGatewayClaim({ node, federationId: fid, gatewayUrl: 'https://n0.example/gateway/', lightningPubkey: '02' + 'ab'.repeat(32), capacitySats: 300000, pegInSats: 60000, atMs: 1,
  inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000, lightningAddr: '127.0.0.1:9735', lightningProof: 'ybndrfg8', pegInOutpoints: [`${'cc'.repeat(32)}:1@900`], ...over }, (h) => schnorr.sign(h, secret));
const MORE = { more: 'x'.repeat(200000) }, PENDING = { pegIns: [{ txid: 'dd'.repeat(32), vout: 0, sats: 50000, confirmations: 2, finality: null }] };

test('the bare claim: as signed it is unchanged and stands; one of another shape or size is none', () => {
  const c = claim(), most = claim({ pegInOutpoints: Array.from({ length: 200 }, (_, i) => `${String(i).padStart(64, '0')}:${i}@${100000 + i}`) });
  assert.deepEqual(GC.bareGatewayClaim(c), c); assert.deepEqual(GC.bareGatewayClaim({ ...c, ...MORE, heldLock: LOCK }), c); assert.deepEqual(GC.bareGatewayClaim({ ...c, heldLock: LOCK }, { beside: true }), { ...c, heldLock: LOCK });
  assert.deepEqual(GC.bareGatewayClaim(most), most, 'the most peg-ins the claim tool reads'); assert.ok(GC.checkGatewayClaim(GC.bareGatewayClaim({ ...most, ...MORE }), verify).ok); const old = claim({ lightningProof: undefined, pegInOutpoints: undefined }); assert.deepEqual(GC.bareGatewayClaim(old), old);
  for (const bad of [null, 7, 'x', { ...c, node: { toString: 1 } }, { ...c, pegInOutpoints: [{}] }, { ...c, pegInOutpoints: 3 }, { ...c, lightningAddr: 'a'.repeat(GC.GATEWAY_CLAIM_BYTES) }]) assert.equal(GC.bareGatewayClaim(bad), null);
  assert.deepEqual(GC.bareGatewayClaim({ ...c, heldLock: { ...LOCK, ...MORE }, pending: PENDING }, { beside: true }), { ...c, pending: PENDING }, 'a lock over the size is left out alone');
});
test('the peg-ins still confirming: kept as the claim tool writes them, at most 200; malformed they are left out and the claim stands', () => {
  const c = claim(), of = (pending) => GC.bareGatewayClaim({ ...c, pending }, { beside: true }), one = PENDING.pegIns[0];
  assert.deepEqual(of({ ...PENDING, ...MORE }), { ...c, pending: PENDING }); assert.deepEqual(of({ pegIns: [{ ...one, ...MORE }] }), { ...c, pending: PENDING }); assert.equal(of({ pegIns: Array(5000).fill(one) }).pending.pegIns.length, 200);
  for (const bad of [7, {}, { pegIns: 3 }, { pegIns: [null] }, { pegIns: [{ ...one, txid: 'x' }] }, { pegIns: [{ ...one, vout: '0' }] }, { pegIns: [{ ...one, sats: {} }] }]) assert.deepEqual(of(bad), c);
  assert.deepEqual(GC.bareGatewayClaim({ ...c, pending: PENDING }), c, 'not in what is handed on');
});
test('the seated gateways\' claims a seat holds and hands on are the signed fields', async () => {
  const c = claim(), read = (g, held = {}) => readSeatedGateways({ federationId: fid, epoch: 9, seats: [node], endpointOf: () => 'https://s0.example', getJson: async () => g, verify, held });
  const got = await read({ ...c, ...MORE, heldLock: LOCK }); assert.deepEqual(got.claims[node], [c]); assert.deepEqual(got.seated.map((x) => x.url), [c.gatewayUrl]);
  assert.deepEqual((await read(null, { [node]: [{ ...c, ...MORE }] })).claims[node], [c], 'one held from before too'); assert.deepEqual((await read({ ...c, lightningAddr: 'a'.repeat(70000) })).unread, [node]);
});
test('the watch keeps the signed fields, the held lock and the peg-ins still confirming, in memory and in the store', async () => {
  const c = claim(), kept = new Map(), keep = { load: async () => Object.fromEntries(kept), save: async (f, e, rows) => { kept.set(String(e), JSON.parse(JSON.stringify(rows))); } };
  const entries = [{ pubkey: Uint8Array.from(Buffer.from(node, 'hex')), bondSats: 50000n, advert: { endpoint: 'https://seat0.example', operatorId: 'op0' } }];
  const fetcher = async (url) => (/gateway-claim/.test(url) ? { status: 200, json: async () => ({ ...c, ...MORE, heldLock: LOCK, pending: PENDING }) } : { status: 200, text: async () => '{"module_public_key":"02' + 'cd'.repeat(32) + '"}' });
  const make = () => createGatewayWatch({ federationId: async () => fid, seated: async () => [node], entries: async () => entries, tip: async () => 144 * 10 + 5, beaconAt: async () => new Uint8Array(32).fill(7), verify, fetcher, keep });
  await make().probe(); const rows = [...kept.values()].map((r) => r[node].claim); assert.deepEqual(rows, [{ ...c, heldLock: LOCK, pending: PENDING }]);
  for (const r of kept.values()) r[node].claim = { ...r[node].claim, ...MORE }; const v = await make().view(); assert.equal(v.gateways[node].probes, 1, 'a row from before is read back bare'); assert.deepEqual(v.gateways[node].pending, PENDING, 'and the health page is told of them');
});
