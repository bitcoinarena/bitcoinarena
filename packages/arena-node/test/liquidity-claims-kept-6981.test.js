// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6981: the providers' claims a guardian holds, in its store - read back only as signed and within their size, cleaned by epoch, and out of the way of the
// prune and of a tree from before the table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { usedMarkerTables, COMMITTEE_TABLES } from '../src/transcript-prune.js';
import { createLiquidityClaimsKept } from '../src/liquidity-claims-kept.js';
import { signLiquidityClaim, LIQUIDITY_CLAIM_BYTES } from '../../arena-protocol/src/liquidity.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const claim = (n, freeSats = 600000) => { const sk = new Uint8Array(32).fill(n); return signLiquidityClaim({ node: toHex(schnorr.getPublicKey(sk)), lightningPubkey: '02' + 'c5'.repeat(32), freeSats, atMs: 1798033000000, channels: [{ peer: '02' + 'a3'.repeat(32), capacitySats: '100000' }] }, (h) => schnorr.sign(h, sk)); };
const rows = (db) => db.prepare('SELECT epoch, node FROM liquidity_claims_held ORDER BY epoch, node').all().map((r) => `${r.epoch}:${r.node.slice(0, 4)}`);

test('kept, read back the same, the newer in place of the older, cleaned by epoch', () => {
  const db = openStore(':memory:'), k = createLiquidityClaimsKept(db), a = claim(1), b = claim(2); assert.equal(k.load(verify).size, 0);
  k.keep(1165, { ...a, more: 'x' }); k.keep(1165, b); k.keep(1164, a); k.keep(1165, claim(1, 700000));
  const got = createLiquidityClaimsKept(db).load(verify); assert.deepEqual([...got.keys()].sort(), [1164, 1165]); assert.deepEqual(got.get(1164).get(a.node), a); assert.deepEqual(got.get(1165).get(b.node), b); assert.equal(got.get(1165).get(a.node).freeSats, '700000');
  k.clean(1165); assert.deepEqual([...k.load(verify).keys()], [1165]); k.clean(1166); assert.deepEqual(rows(db), []);
});
test('a row changed in the store is as if not there: another amount, another node, too long, no JSON', () => {
  const db = openStore(':memory:'), k = createLiquidityClaimsKept(db), a = claim(1), put = (node, body) => db.prepare('INSERT INTO liquidity_claims_held VALUES (1165, ?, ?)').run(node, body);
  put(a.node, JSON.stringify({ ...a, freeSats: '9000000' })); put('b1'.repeat(32), JSON.stringify(a)); put('b2'.repeat(32), '{'); put('b3'.repeat(32), 'null'); put('b4'.repeat(32), JSON.stringify({ ...a, x: 'y'.repeat(LIQUIDITY_CLAIM_BYTES) }));
  assert.equal(k.load(verify).size, 0); k.keep(1165, { ...a, lightningAddr: 'a'.repeat(LIQUIDITY_CLAIM_BYTES) }); assert.equal(k.load(verify).size, 0, 'nor is one over the size written'); k.keep(1165, a); assert.equal(k.load(verify).get(1165).size, 1, 'a good one takes the bad row\'s place');
});
test('nothing that reads the store by its tables meets it: the prune, and the gateway seatings a tree before it loads', () => {
  const db = openStore(':memory:'); assert.ok(!usedMarkerTables(db).includes('liquidity_claims_held')); assert.ok(!COMMITTEE_TABLES.includes('liquidity_claims_held'));
  assert.deepEqual(db.prepare('PRAGMA table_info(liquidity_claims_held)').all().map((c) => c.name), ['epoch', 'node', 'body']); createLiquidityClaimsKept(db).keep(1165, claim(1));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'gateway_seatings'").get().n, 0, 'nothing is written there');
});
