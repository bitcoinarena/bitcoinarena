// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4178: a GET /items record as a seat serves it - the purchase bytes and the buyer's items-key signature over its id. ownedItems keeps
// only such records, so a test's honest seat serves one of these, not a bare { id, itemId, gameName }.
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePurchase, purchaseId } from '../../arena-protocol/src/purchase.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => Uint8Array.from([2, ...b32(n)]);

/** { id, gameDev, itemId, gameName, purchase, signature } of a purchase `secret` (the items key) signed; `n` varies the txid (one purchase per n) */
export function servedPurchase(secret, { gameName = 'nextblock', itemId = 'large-truck', n = 1 } = {}) {
  const p = { gameDevPubkey: b32(0xde), gameName, itemId, priceSat: 500n, playerPubkey: schnorr.getPublicKey(secret), federationId: b32(0xfe),
    txid: b32(n), servedFromMs: 0n, servedToMs: 1n, servedRoot: b32(0x5e), outputs: [{ outIdx: 0, pk: pk33(0x11), msat: 500000n }], boughtAtMs: 1n };
  const id = purchaseId(p);
  // kanban #4187: a seat serves the developer key too (item-purchase-seat.js itemsOwned), and ownedItems checks it against the bytes
  return { id: toHex(id), gameDev: toHex(p.gameDevPubkey), itemId, gameName, purchase: toHex(encodePurchase(p)), signature: toHex(schnorr.sign(id, secret)) };
}
