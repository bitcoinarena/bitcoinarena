// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TAG SWITCH TAKES ITS NETWORK EXPLICITLY (kanban #5012, spec ruling #5242 Q3 (b)): a process that names no network computes no
// tag - not testnet4's by default - and says which name is missing. Once testnet4 is named, its tags are the ones it had before: the same
// tag at the same height, epoch and time on both sides of its point. The tests run in this order: the first one needs a fresh process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { tagAt, tagsAccepted, tagSwitch, setTagNetwork, setTagSwitchForTests, TAG_SWITCH } from '../src/tag-switch.js';
import { dutyTicket } from '../src/duty.js';
import { foundingId } from '../src/guardian-founding.js';
import { signGatewayClaim, checkGatewayClaim } from '../src/gateway-claim.js';
import { signGatewaySeating, standingSeating } from '../src/gateway-seating.js';
import { signLiquiditySeating, standingLiquiditySeating } from '../src/liquidity-seating.js';
import { signLiquidityClaim, checkLiquidityClaim } from '../src/liquidity.js';

const NO_NETWORK = /the tag switch's network is not named: call setTagNetwork\('mainnet' \| 'testnet4' \| 'regtest'\) before the first tag use/;
const secret = new Uint8Array(32).fill(9);
const claimFields = { node: Buffer.from(schnorr.getPublicKey(secret)).toString('hex'), federationId: 'ab'.repeat(32), gatewayUrl: 'https://gw.example/',
  lightningPubkey: `02${'cd'.repeat(32)}`, capacitySats: 1, pegInSats: 1, atMs: Date.parse('2026-12-01T00:00:00Z') };
/** `fn` refuses with the missing network's error; a value it computes instead is named in the failure. */
function refuses(fn, what) {
  let v;
  try { v = fn(); } catch (e) { assert.match(e.message, NO_NETWORK, what); return; }
  assert.fail(`${what}: computed ${typeof v === 'bigint' ? v.toString(16) : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : JSON.stringify(v)} with no network named`);
}

test('a process that names no network computes no tag: every use refuses, naming the missing network', () => {
  refuses(() => tagAt('duty', { height: 157064 }), 'a tag at a height');
  refuses(() => tagsAccepted('gatewayClaim', { ms: Date.parse('2026-12-01T00:00:00Z') }), 'the tags a signature is accepted under');
  refuses(() => tagSwitch(), 'the switch itself');
  refuses(() => dutyTicket(new Uint8Array(32), 497905, new Uint8Array(32)), 'a duty ticket');
  refuses(() => foundingId(new Uint8Array(32), 157064), 'a founding id');
  refuses(() => signGatewayClaim(claimFields, (h) => schnorr.sign(h, secret)), 'signing a claim');
  // a claim's check says so too, not "not signed": a seat with no network would otherwise turn every claim away without a word
  const claim = underPoint('testnet4', () => signGatewayClaim(claimFields, (h) => schnorr.sign(h, secret)));
  refuses(() => checkGatewayClaim(claim, (s, m, k) => schnorr.verify(s, m, k)), 'checking a claim');
  const sign = (h) => schnorr.sign(h, secret), verify = (x, m, k) => schnorr.verify(x, m, k), me = claimFields.node, federationId = 'ab'.repeat(32), epoch = 1095;
  const ofFederation = { federationId, epoch, seated: [me], threshold: 1, verify };
  const seating = underPoint('testnet4', () => signGatewaySeating({ federationId, epoch, seats: [me] }, me, sign));
  refuses(() => standingSeating({ signed: [seating], ...ofFederation }), 'counting a gateway seating');
  const list = underPoint('testnet4', () => signLiquiditySeating({ federationId, epoch, providers: [{ node: me, weight: '1' }] }, me, sign));
  refuses(() => standingLiquiditySeating({ signed: [list], ...ofFederation }), 'counting a liquidity seating');
  const liquidity = underPoint('testnet4', () => signLiquidityClaim({ node: me, lightningPubkey: `02${'cd'.repeat(32)}`, freeSats: 1, atMs: Date.parse('2026-12-01T00:00:00Z') }, sign));
  refuses(() => checkLiquidityClaim(liquidity, verify), 'checking a liquidity claim');
});

// `fn` under `net`'s point as a test's own (setTagSwitchForTests), so the process still names no network after it
function underPoint(net, fn) {
  const was = setTagSwitchForTests(TAG_SWITCH[net]);
  try { return fn(); } finally { setTagSwitchForTests(was); }
}

test('a switch handed in needs no network: an explicit point, or none', () => {
  assert.equal(tagAt('duty', { height: 157064 }, TAG_SWITCH.testnet4), 'ARENA/v1/DUTY');
  assert.equal(tagAt('duty', { height: 157064 }, null), 'BLWP/v1/DUTY');
  assert.deepEqual(tagsAccepted('duty', { height: 157063 }, TAG_SWITCH.testnet4), ['BLWP/v1/DUTY', 'ARENA/v1/DUTY']);
  underPoint('regtest', () => assert.equal(tagAt('duty', { height: 157064 }), 'BLWP/v1/DUTY', "a test's own point"));
  refuses(() => tagAt('duty', { height: 1 }), 'and none again after it');
  assert.throws(() => setTagNetwork(undefined), /no tag switch for network undefined/);
  assert.throws(() => setTagNetwork('signet'), /no tag switch for network signet/);
  refuses(() => tagAt('duty', { height: 1 }), 'a refused name names nothing');
});

// What every tag was at the base (66669d28f1), when testnet4 was this process's network without anybody naming it: H 157,064, its
// block's time T 2026-10-20 01:00Z; epoch 1090 starts at 156,960, 1091 at 157,104.
const T = Date.parse('2026-10-20T01:00:00Z');
const BEFORE = {
  duty: ['BLWP/v1/DUTY', 'ARENA/v1/DUTY'], guardianTicket: ['BLWP/v1/GUARDIAN', 'ARENA/v1/GUARDIAN'],
  gatewayTicket: ['BLWP/v1/GATEWAY', 'ARENA/v1/GATEWAY'], gatewayClaim: ['BLWP/v1/GATEWAY_CLAIM', 'ARENA/v1/GATEWAY_CLAIM'],
  gatewaySeating: ['BLWP/v1/GATEWAY_SEATING', 'ARENA/v1/GATEWAY_SEATING'], liquidityTicket: ['BLWP/v1/LIQUIDITY', 'ARENA/v1/LIQUIDITY'],
  liquidityClaim: ['BLWP/v1/LIQUIDITY_CLAIM', 'ARENA/v1/LIQUIDITY_CLAIM'], liquidityFunds: ['BLWP/v1/LIQUIDITY_FUNDS', 'ARENA/v1/LIQUIDITY_FUNDS'],
  liquiditySeating: ['BLWP/v1/LIQUIDITY_SEATING', 'ARENA/v1/LIQUIDITY_SEATING'], founding: ['BLWP/v1/FOUNDING', 'ARENA/v1/FOUNDING'],
  foundingSetup: ['BLWP/v1/FOUNDING_SETUP', 'ARENA/v1/FOUNDING_SETUP'],
};
const SIDES = [
  [{ height: 157063 }, 'old'], [{ height: 157064 }, 'new'], [{ epoch: 1090 }, 'old'], [{ epoch: 1091 }, 'new'], [{ ms: T - 1 }, 'old'], [{ ms: T }, 'new'],
];

test('testnet4 named: every tag as it was before, on both sides of its point', () => {
  setTagNetwork('testnet4');
  for (const [name, [old, neu]] of Object.entries(BEFORE)) {
    for (const [at, side] of SIDES) {
      assert.equal(tagAt(name, at), side === 'old' ? old : neu, `${name} at ${JSON.stringify(at)}`);
      assert.deepEqual(tagsAccepted(name, at), side === 'old' ? [old, neu] : [neu], `${name} accepted at ${JSON.stringify(at)}`);
    }
    assert.equal(tagAt(name, undefined), old, `${name} with nothing to compare`);
  }
  // and the bytes they make, as the base made them
  const k = new Uint8Array(32).fill(7), seed = new Uint8Array(32).fill(3);
  assert.equal(dutyTicket(new Uint8Array(32), 497904, k).toString(16), 'c74f2c6a2c0612cba563d496bc81e61d17f4a5a552f07b7eb1cc6e82449d4d3c', 'the hour before T');
  assert.equal(dutyTicket(new Uint8Array(32), 497905, k).toString(16), 'f441a07e58db1e92af28f40d40dcbc6747b6bfe173d275c2942e8727d92421f2', "T's hour");
  assert.equal(Buffer.from(foundingId(seed, 157063)).toString('hex'), '706037e3cc89ad992c2223e702ae805974f1d39d8cd7ae08622baa3b456cd975', 'a founding at H - 1');
  assert.equal(Buffer.from(foundingId(seed, 157064)).toString('hex'), 'e174f5ee95a198344012adf3055fba2c71b7f2624ad1e3b19d369242d6160390', 'a founding at H');
});

test('regtest and mainnet named: no point, the old tags at every height and time', () => {
  for (const net of ['regtest', 'mainnet']) {
    setTagNetwork(net);
    for (const [name, [old]] of Object.entries(BEFORE)) for (const [at] of SIDES) assert.equal(tagAt(name, at), old, `${net}: ${name} at ${JSON.stringify(at)}`);
  }
});
