// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 collusion client #1 (P1, P11; the #1558 / #2421 / #3575 rule under two colluding seats). ownedItems keeps a purchase once
// TWO seats name it (need = 2), and never checks the purchase record against the player's own items key - though GET /items serves the
// record's bytes and the buyer's signature beside it. Two colluding seats of the round's seven, each on its own host (two votes even after
// #3575), list a made-up purchase of 'large-truck' under the honest player's items key; five honest seats list nothing. ownedItems keeps
// it, entryItemsFor signs it into the entry with the player's items key (the page plays with every owned item by default), the stake is
// already locked (index.html: the entry is built after the stake lock), and every honest seat refuses the entry (round.js: "is not one
// this seat keeps for this game") - the player can join no paid round of an item-selling game while the two seats keep answering so.
// SAFE: a purchase the player never signed - or that five honest seats of seven do not keep - is not owned and is never signed into an entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { ownedItems, entryItemsFor, itemsKeyFor } from '../src/item-buy.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', requiredProtocolVersion: 10,
  items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }] };
const FAKE = 'ab'.repeat(32);
const CURVE = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };

test('wf1489 q90 #1: two colluding seats of seven do not make up an owned item that the entry then signs', async () => {
  const key = itemsKeyFor(b32(0x42), CURVE);
  const colluders = new Set(['liar1.test', 'liar2.test']);
  const fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname !== '/items') return { ok: false, status: 404, text: async () => 'no' };
    // the made-up record: no purchase bytes the player signed, a junk signature
    const items = colluders.has(u.host) ? [{ id: FAKE, gameName: 'nextblock', itemId: 'large-truck', txid: 'cd'.repeat(32), purchase: '00', signature: 'ee'.repeat(64) }] : [];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ items }), text: async () => JSON.stringify({ items }) };
  };
  const seats = ['http://liar1.test', 'http://liar2.test', 'http://a.test', 'http://b.test', 'http://c.test', 'http://d.test', 'http://e.test'];
  const owned = await ownedItems({ seats, player: key.pubkey, gameName: 'nextblock', fetch });
  const items = entryItemsFor({ round: { protocolVersion: 10 }, roundId: b32(1), playerPubkey: b32(2), owned, use: null, manifest: MANIFEST, key });
  console.log('  FACTS q90-1:', JSON.stringify({ owned: owned.map((o) => ({ id: o.id.slice(0, 8), itemId: o.itemId })), entryItems: items.map((i) => ({ itemId: i.itemId, purchase: Buffer.from(i.purchaseId).toString('hex').slice(0, 8) })) }));
  assert.deepEqual(owned, [], 'two colluding seats of seven made up a purchase the player never signed and no honest seat keeps: the entry names it and every honest seat refuses it after the stake is locked');
});
