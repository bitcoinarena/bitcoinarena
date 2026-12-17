// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit gossip r2-1: GAP IN THE #2422 FIX - FIRST COME HOLDS THE GATEWAY. #2422 made a gateway (its URL, its module key) "held by the first
// node this guardian saw name it". Nothing ties the gateway to the node that signed the claim, so which claim is "first" is only the order
// the probe walks the seated guardians in (the federation record's guardian order) - or who named it first in time (a gateway that comes
// up or moves to a new URL). A seated guardian that comes before the honest operator in that order and names the honest gateway's URL owns
// it: the honest operator's own claim is probed as down, it loses its gateway seat and its routed volume, and the borrower takes both.
// Safe behaviour: the operator that runs the gateway keeps its seat and its volume whatever the order of the seated guardians.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createGatewayWatch } from '../src/gateway-watch.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const fid = 'f0'.repeat(32);
const keys = [1, 2, 3].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const claimOf = (i, url) => signGatewayClaim({ node: keys[i].hex, federationId: fid, gatewayUrl: url, lightningPubkey: '02' + 'ab'.repeat(32),
  capacitySats: 300000, pegInSats: 60000, atMs: 1, inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000 }, (h) => schnorr.sign(h, keys[i].secret));
const K0 = '02' + '11'.repeat(32), K2 = '03' + '22'.repeat(32);

test('a guardian listed before the honest operator and naming its gateway URL does not take that operator\'s gateway seat or volume', async () => {
  // node 0: honest gateway at n0; node 2: honest gateway at n2; node 1 (the attacker) runs no gateway and signs a claim naming n0's URL
  const claims = { 0: claimOf(0, 'https://n0.example/gateway/'), 1: claimOf(1, 'https://n0.example/gateway/'), 2: claimOf(2, 'https://n2.example/gateway/') };
  const modKey = { 0: K0, 2: K2 };
  const entries = keys.map((k, i) => ({ pubkey: Uint8Array.from(Buffer.from(k.hex, 'hex')), bondSats: 50000n, advert: { endpoint: `https://seat${i}.example`, operatorId: `op${i}` } }));
  const fetcher = async (url) => {
    const seat = /^https:\/\/seat(\d)\.example\/gateway-claim\?federation=[0-9a-f]{64}$/.exec(url);
    if (seat) return { status: 200, json: async () => claims[seat[1]] };
    const gw = /^https:\/\/n(\d)\.example\/gateway\/routing_info$/.exec(url);
    if (gw) return { status: 200, text: async () => JSON.stringify({ module_public_key: modKey[gw[1]] }) };
    throw new Error(`unexpected ${url}`);
  };
  let calls = 0;
  const incoming = async () => { calls++; return { ok: true, next: calls, contracts: calls > 1 ? [{ refundPk: K0, amountMsat: '5000000' }] : [] }; };
  // THE ONLY CHANGE AGAINST wf1489-r11-gossip-1: the record lists the attacker (node 1) before the honest operator (node 0)
  const order = [keys[1].hex, keys[0].hex, keys[2].hex];
  const w = createGatewayWatch({ federationId: async () => fid, seated: async () => order, entries: async () => entries,
    tip: async () => 144 * 10 + 5, beaconAt: async () => new Uint8Array(32).fill(7), verify, fetcher, incoming });
  for (let i = 0; i < 3; i++) await w.probe();
  const v = await w.view();
  assert.equal(v.seated.length, 2);
  assert.ok(v.seated.includes(keys[0].hex), `the operator that runs gateway n0 lost its seat; seated ${v.seated.map((n) => n.slice(0, 8)).join(', ')} (${JSON.stringify(v.ineligible || [])})`);
  assert.ok(!v.seated.includes(keys[1].hex), 'the node that runs no gateway of its own holds a gateway seat');
  assert.equal(v.gateways[keys[1].hex].volumeSats, '0', 'gateway n0\'s routed volume is credited to the node that named its URL first');
  assert.equal(v.gateways[keys[0].hex].volumeSats, '5000', 'the operator of gateway n0 is credited nothing of what it routed');
});
