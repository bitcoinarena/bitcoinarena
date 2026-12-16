// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 audit q91 (outsider, settlement/donations): THE #2809 FIX STOPS AT THE GIFT DOOR - AN ITEM PURCHASE OVER AN ENTRY'S
// DONATION OUTPUTS STILL RELABELS THEM. keepDonationGift (kanban #2809) now refuses a gift whose output this seat keeps for an entry.
// keepItemPurchase has no such check: it checks only that no other PURCHASE holds the txid, then keepDonations -> putDonationOutputs
// (INSERT OR REPLACE) rewrites the entry's rows: entry id -> the purchase id, round id -> zeros. legacyImage (on by default in server.js)
// takes a contract whose image is the buyer's key alone - exactly the image an entry's donation contract carries (senderOnContract).
// Once relabelled, outputClaimedByAnother sees no held entry at those outputs, so a second entry can name them again.
// SAFE: a purchase is not kept over outputs that already pay for an entry, and the entry's rows stay the entry's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { keepItemPurchase } from '../src/item-purchase-seat.js';
import { verifyDonationOutputs, donationContractFields } from '../src/stake-lock-signer-node.js';
import { purchaseOutputs, purchaseId } from '../../arena-protocol/src/purchase.js';
import { ITEMS_VERSION } from '../../arena-protocol/src/constants.js';
import { SERVED_WINDOW_MS } from '../../arena-protocol/src/served-nodes.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';
import { joinedWithLock, CLAIM } from './lock-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const SECRET = b32(0x77), PLAYER = schnorr.getPublicKey(SECRET);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: ITEMS_VERSION };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const NODES = Array.from({ length: 7 }, (_, i) => ({ key: (i + 1).toString(16).padStart(2, '0').repeat(32), rounds: 1 }));
const TO = 1792090683000n, FROM = TO - BigInt(SERVED_WINDOW_MS);
const SERVED = { fromMs: FROM, toMs: TO, nodes: NODES, root: 'ab'.repeat(32) };
const TXID = b32(0x7a);
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const at = (o) => `${toHex(o.txid)}:${o.outIdx}`;

test('an item purchase naming an entry\'s donation output does not take it from the entry (the #2809 rule at the item door)', async () => {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  try {
    // ONE TRANSACTION the player paid: the item's split (nodes and both developer sets), every contract with the player's key as image
    const { outputs } = purchaseOutputs({ priceSat: 500n, servedKeys: NODES.map((n) => n.key), networkSet: NET, gameSet: NET });
    const outs = outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
    const held = new Map(outs.map((o) => [at({ txid: TXID, outIdx: o.outIdx }), cid(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: PLAYER }))]));
    const port = { async status(o) { const id = held.get(at(o)); return id ? { blockCount: 1, stored: { contractId: id, blocksLeft: 0 } } : null; },
      async contractId(f) { return cid(f); } };
    // AN ENTRY'S DONATION, verified and kept first: its one output is the transaction's output to developer key 0x11, under the entry
    const dev = outs.find((o) => toHex(o.pk) === toHex(pk33(0x11)));
    const ENTRY = b32(0xee);
    const v = await verifyDonationOutputs({ round: s.d.round, port, entryIdBytes: ENTRY, federationId: b32(0xfe),
      entry: { roundId: b32(0x01), playerPubkey: PLAYER, donationMsat: dev.msat, donationOutpoints: [{ txid: TXID, outIdx: BigInt(dev.outIdx) }] },
      recipients: [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 10000 }] });
    assert.equal(v.ok, true, v.why);
    s.d.round.putDonationOutputs(v.rows);
    assert.equal(toHex(s.d.round.donationOutputAt({ txid: TXID, outIdx: BigInt(dev.outIdx) }).entryId), toHex(ENTRY), 'precondition: the row is the entry\'s');
    // THE PLAYER THEN SIGNS AN ITEM PURCHASE over the very same transaction and POSTs /item-purchase (keepDonations as server.js wires it)
    const body = { gameDevPubkey: MANIFEST.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, playerPubkey: PLAYER, federationId: b32(0xfe),
      txid: TXID, servedFromMs: FROM, servedToMs: TO, servedRoot: b32(0xab), outputs: outs, boughtAtMs: TO + 60000n };
    const p = { ...body, signature: schnorr.sign(purchaseId(body), SECRET) };
    const kept = await keepItemPurchase({ p, manifest: MANIFEST, networkSet: NET, gameSet: NET, served: SERVED, port, db: s.d.round.db, verify,
      keepDonations: (rows) => s.d.round.putDonationOutputs(rows), legacyImage: true });
    const now = s.d.round.donationOutputAt({ txid: TXID, outIdx: BigInt(dev.outIdx) });
    console.log('  FACTS:', JSON.stringify({ purchase: { ok: kept.ok, kept: kept.kept, id: kept.id ? kept.id.slice(0, 16) : null },
      rowEntryNow: toHex(now.entryId).slice(0, 16), entry: toHex(ENTRY).slice(0, 16) }));
    assert.equal(toHex(now.entryId), toHex(ENTRY),
      `the purchase (ok: ${kept.ok}, kept: ${kept.kept}) relabelled the entry's donation output to ${toHex(now.entryId).slice(0, 16)} (INSERT OR REPLACE): the entry no longer holds it`);
  } finally { await s.close(); }
});
