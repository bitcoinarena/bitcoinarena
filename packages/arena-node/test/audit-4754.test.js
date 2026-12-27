// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4754 (kanban #4754, wf20-c1-pat-custody-1, P2/P4): "a lock two claims name counts for neither" (gateway-watch.js lockNamed) counts every claim's heldLock
// outpoint BEFORE its reads are checked. A held lock's reads name the gateway they were read for (heldReadHash covers `gateway`), so a
// copy of an honest gateway's heldLock served beside ANOTHER node's claim stands for nothing there - yet it still makes the honest
// lock "named twice", and the honest gateway's proved peg-in drops to 0. The heldLock sits beside the claim, outside its signature
// (withHeldLock), and the honest one is public at the honest node's GET /gateway-claim: one seated guardian copies it into its own
// /gateway-claim answer and every guardian ranks the honest gateway with no proved peg-in (seat rank under peg-in pressure, and the
// signed seating's pegIns that weight the gateways' fee part).
//
// Safe behaviour: a held lock that does not stand for the claim it is served with (its reads name another gateway) is not counted as
// a naming of that lock; the honest gateway keeps min(proved, held). A lock genuinely read for two gateways still counts for neither.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createGatewayWatch } from '../src/gateway-watch.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signHeldRead } from '../../arena-protocol/src/held-proof.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const fid = 'f0'.repeat(32);
const keys = [1, 2, 3, 4].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const claimOf = (i, over = {}) => signGatewayClaim({ node: keys[i].hex, federationId: fid, gatewayUrl: `https://n${i}.example/gateway/`, lightningPubkey: '02' + 'ab'.repeat(32),
  capacitySats: 300000, pegInSats: 60000, atMs: 1, inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000, ...over }, (h) => schnorr.sign(h, keys[i].secret));
const heldLockOf = (i, { epoch = 40, sat = 1_000_000n, outpoint = `${String(i + 1).repeat(64)}:0`, signers = keys.slice(0, 3) } = {}) => {
  const lock = { outpoint, contractId: '77'.repeat(32), amountMsat: String(sat * 1000n) };
  return { ...lock, reads: signers.map((g) => signHeldRead({ federationId: fid, epoch, gateway: keys[i].hex, ...lock, blocksLeft: 6, tipHeight: epoch * 144 + 72 }, g.hex, (h) => schnorr.sign(h, g.secret))) };
};
const pa = 'aa'.repeat(32) + ':1', pb = 'bb'.repeat(32) + ':0';
const coins = new Map([[pa, 60_000n], [pb, 25_000n]]);

function watchOf({ held0, held1 }) {
  // node 0: the honest gateway (its own peg-in and its own held lock); node 1: a seated guardian that serves a copy of node 0's heldLock
  const claims = { 0: { ...claimOf(0, { pegInOutpoints: [`${pa}@5700`] }), heldLock: held0 }, 1: { ...claimOf(1, { pegInOutpoints: [`${pb}@5700`] }), ...(held1 ? { heldLock: held1 } : {}) } };
  const entries = keys.map((k, i) => ({ pubkey: Uint8Array.from(Buffer.from(k.hex, 'hex')), bondSats: 50000n, advert: { endpoint: `https://seat${i}.example`, operatorId: `op${i}` } }));
  const fetcher = async (url) => {
    const seat = /^https:\/\/seat(\d)\.example\/gateway-claim\?federation=[0-9a-f]{64}$/.exec(url);
    if (seat) return claims[seat[1]] ? { status: 200, json: async () => JSON.parse(JSON.stringify(claims[seat[1]])) } : { status: 404, json: async () => ({}) };
    const gw = /^https:\/\/n(\d)\.example\/gateway\/routing_info$/.exec(url);
    const f = { base: 0, parts_per_million: 0 };
    return { status: 200, text: async () => JSON.stringify({ module_public_key: '02' + ('c' + (gw ? gw[1] : 'd')).repeat(32), send_fee_default: f, send_fee_minimum: f, receive_fee: f }) };
  };
  return createGatewayWatch({ federationId: async () => fid, seated: async () => [keys[0].hex, keys[1].hex], entries: async () => entries, tip: async () => 144 * 40 + 5,
    beaconAt: async () => new Uint8Array(32).fill(7), verify, fetcher, federationCoins: async () => coins, heldSetFor: async () => ({ seated: keys.map((k) => k.hex), threshold: 3 }),
    rulesNetwork: 'regtest', rulesEpoch: 0, outpointAt: async () => true });
}
const viewOf = async (w) => { await w.probe(); return (await w.view()).gateways; };

test('control: the honest gateway alone proves its peg-in up to its held lock', async () => {
  const g = await viewOf(watchOf({ held0: heldLockOf(0), held1: null }));
  assert.equal(g[keys[0].hex].provedPegInSats, '60000');
});

test('wf20-c1-pat-custody-1: a copy of the honest held lock beside another seated guardian\'s claim does not zero the honest gateway\'s proved peg-in', async () => {
  const honest = heldLockOf(0);
  const copy = JSON.parse(JSON.stringify(honest));   // read off the honest node's public GET /gateway-claim
  const g = await viewOf(watchOf({ held0: honest, held1: copy }));
  assert.equal(g[keys[1].hex].heldLockSats, '0', 'the copy stands for nothing beside the copier\'s claim (its reads name the honest gateway)');
  assert.equal(g[keys[0].hex].heldLockSats, '1000000', `the honest gateway's own held lock still stands for it; got heldLockSats ${g[keys[0].hex].heldLockSats}`);
  assert.equal(g[keys[0].hex].provedPegInSats, '60000', `the honest gateway's proved peg-in is knocked to ${g[keys[0].hex].provedPegInSats} by a lock copy that proves nothing for the copier`);
});

// kanban #6726 (audit #6135): the held lock is not covered by the claim's signature, and the ranking reads its fields as text
test('#6726 a held lock with a field of another type counts for nothing, and the view stands: the honest gateway keeps its own', async () => {
  const odd = { toString: 1 }, own = heldLockOf(1);
  for (const held1 of [{ outpoint: odd }, { ...own, amountMsat: odd }, { ...own, contractId: [odd] }, { ...own, reads: [{ ...own.reads[0], contractId: odd }, null, 7] }, { ...own, reads: odd }, odd, [odd], 'x']) {
    const g = await viewOf(watchOf({ held0: heldLockOf(0), held1 }));
    assert.deepEqual([g[keys[0].hex].provedPegInSats, g[keys[0].hex].heldLockSats, g[keys[1].hex].heldLockSats], ['60000', '1000000', '0'], JSON.stringify(held1).slice(0, 80));
  }
  // one bad read costs only itself: the three good ones beside it still count
  const g = await viewOf(watchOf({ held0: heldLockOf(0), held1: { ...own, reads: [{ guardian: odd }, ...own.reads] } }));
  assert.equal(g[keys[1].hex].heldLockSats, '1000000');
});
