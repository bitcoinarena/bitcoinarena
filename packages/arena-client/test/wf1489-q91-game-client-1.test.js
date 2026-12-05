// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 (malicious game author): another developer publishes a game under the SAME gameName ("nextblock") with his own key and
// sells an item with the same item id ("large-truck"). A player who bought it there (a real, player-signed purchase every honest seat
// keeps) must not have that purchase named in entries of the genuine Next Block: every honest seat refuses an entry whose purchase is not
// of the round game's developer (arena-node round.js "is not one this seat keeps for this game"), after the stake is locked.
// Safe behaviour: the items an entry of the genuine game plays with are only purchases of that game's developer key.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ownedItems, entryItemsFor } from '../src/item-buy.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodePurchase, purchaseId } from '../../arena-protocol/src/purchase.js';

const secrets = [0x51, 0x52, 0x53].map((n) => new Uint8Array(32).fill(n));
const census = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, k) => schnorr.verify(sig, msg, k);
const seats = ['https://seats.example/s1', 'https://seats.example/s2', 'https://seats.example/s3'];
const REAL_DEV = '11'.repeat(32);
const CLONE_DEV = '22'.repeat(32);
// both are real purchases by this player, kept by every honest seat (GET /items answers them in kept_ms order: the clone was bought first).
// kanban #4187: real purchase bytes signed by the player's items key, so the #4178 check (servedPurchaseHolds) keeps both
const PLAYER_SECRET = new Uint8Array(32).fill(9);
const PLAYER = schnorr.getPublicKey(PLAYER_SECRET);
const bought = (dev, n) => {
  const rec = { gameDevPubkey: fromHex(dev), gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, playerPubkey: PLAYER,
    federationId: new Uint8Array(32).fill(0xfe), txid: new Uint8Array(32).fill(n), servedFromMs: 0, servedToMs: 1, servedRoot: new Uint8Array(32).fill(0xee),
    outputs: [{ outIdx: 0, pk: new Uint8Array(33).fill(2), msat: 1000n }], boughtAtMs: 1 };
  const bytes = encodePurchase(rec);
  const id = purchaseId(rec);
  return { id: toHex(id), gameDev: dev, gameName: 'nextblock', itemId: 'large-truck', txid: toHex(new Uint8Array(32).fill(n)), purchase: toHex(bytes),
    signature: toHex(schnorr.sign(id, PLAYER_SECRET)) };
};
const CLONE = bought(CLONE_DEV, 1);
const REAL = bought(REAL_DEV, 2);
const asked = [];
const fetch = async (url) => {
  if (url.includes('/identity?nonce=')) {
    const i = seats.findIndex((s) => url.startsWith(s + '/'));
    if (i < 0) return new Response('no', { status: 404 });
    const nonce = fromHex(new URL(url).searchParams.get('nonce'));
    return Response.json({ node: census[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) });
  }
  asked.push(url);
  // an honest seat: itemsOwned filters by game name, and by developer only when the page names one (&dev=)
  const dev = new URL(url).searchParams.get('dev');
  return Response.json({ items: [CLONE, REAL].filter((it) => !dev || it.gameDev === dev) });
};
beforeEach(() => { forgetProofs(); asked.length = 0; });

// the genuine Next Block manifest (developer REAL_DEV) selling large-truck
const realManifest = { gameName: 'nextblock', gameDevPubkey: fromHex(REAL_DEV), version: 7, items: [{ id: 'large-truck', name: 'Large truck', priceSat: 500n, unlock: new Uint8Array(32).fill(7) }] };

test('an entry of the genuine game names only purchases of its own developer, never a same-name clone\'s', async () => {
  const owned = await ownedItems({ seats, player: PLAYER, gameName: realManifest.gameName, fetch, keys: census, verify });
  const items = entryItemsFor({ round: { protocolVersion: 10 }, roundId: new Uint8Array(32).fill(3), playerPubkey: new Uint8Array(32).fill(2),
    owned, use: owned.map((o) => o.itemId), manifest: realManifest, key: { sign: () => new Uint8Array(64) } });
  const named = items.map((it) => toHex(it.purchaseId));
  const devOf = (id) => [CLONE, REAL].find((x) => x.id === id).gameDev;
  assert.ok(named.length > 0, 'the player owns a genuine large-truck: the entry plays with it');
  for (const id of named) assert.equal(devOf(id), REAL_DEV, `the entry names purchase ${id.slice(0, 16)} of developer ${devOf(id).slice(0, 16)} (another developer's same-name game): every honest seat refuses this entry after the stake is locked`);
});
