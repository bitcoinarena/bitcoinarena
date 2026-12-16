// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 audit q91 (outsider, settlement/donations): THE #2809 FIX GUARDS ONE ORDER ONLY. A gift is now refused over outputs an
// ENTRY already keeps - but an ENTRY is still taken over outputs a kept GIFT (or a kept ITEM PURCHASE) already paid: verifyDonationOutputs
// asks outputClaimedByAnother, which counts a row only when its entry_id decodes as a held entry (kanban #2662) - a gift's or a purchase's
// id is no entry, so the outputs read as free. The entry's donation is then paid by money already credited as the gift / the item, and
// putDonationOutputs (INSERT OR REPLACE) moves the rows to the entry. One payment backs a gift with donor credit (or an owned item) and an
// entry's donation (on protocol 11..26 the developers' part an entry must pay).
// SAFE: an entry is not taken on donation outputs this seat keeps for a gift or a purchase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { keepDonationGift } from '../src/donation-gift-seat.js';
import { keepItemPurchase } from '../src/item-purchase-seat.js';
import { verifyDonationOutputs, donationContractFields } from '../src/stake-lock-signer-node.js';
import { donationGiftId, giftOutputs, GIFT_TO_NETWORK } from '../../arena-protocol/src/donation-gift.js';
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
const SET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const NOW = 1792240000000;
const TXID = b32(0x7a);
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const at = (o) => `${toHex(o.txid)}:${o.outIdx}`;
const fedHolding = (outs) => {
  const held = new Map(outs.map((o) => [at({ txid: TXID, outIdx: o.outIdx }), cid(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: PLAYER }))]));
  return { async status(o) { const id = held.get(at(o)); return id ? { blockCount: 1, stored: { contractId: id, blocksLeft: 0 } } : null; }, async contractId(f) { return cid(f); } };
};

test('an entry is not taken on donation outputs a kept gift already paid (the reverse order of #2809)', async () => {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  try {
    const totalMsat = 500000n;
    const outs = giftOutputs({ totalMsat, recipients: SET }).map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
    const port = fedHolding(outs);
    // THE GIFT FIRST: signed by the player's key, kept, its outputs indexed under the gift
    const body = { target: GIFT_TO_NETWORK, gameDevPubkey: b32(0xde), gameName: '', donor: PLAYER, federationId: b32(0xfe), txid: TXID, totalMsat, outputs: outs, atMs: BigInt(NOW) };
    const g = { ...body, signature: schnorr.sign(donationGiftId(body), SECRET) };
    const kept = await keepDonationGift({ g, recipients: SET, port, db: s.d.round.db, verify, keepRows: (rows) => s.d.round.putDonationOutputs(rows), nowMs: NOW });
    assert.deepEqual([kept.ok, kept.kept], [true, 'new'], kept.why);
    // THEN AN ENTRY of the same key naming the very same outputs as its donation
    const ENTRY = b32(0xee);
    const v = await verifyDonationOutputs({ round: s.d.round, port, entryIdBytes: ENTRY, federationId: b32(0xfe),
      entry: { roundId: b32(0x01), playerPubkey: PLAYER, donationMsat: totalMsat, donationOutpoints: outs.map((o) => ({ txid: TXID, outIdx: BigInt(o.outIdx) })) },
      recipients: SET });
    if (v.ok) s.d.round.putDonationOutputs(v.rows);   // what the /lock door does with a donation that stands
    const now = s.d.round.donationOutputAt({ txid: TXID, outIdx: 0n });
    console.log('  FACTS:', JSON.stringify({ gift: kept.id.slice(0, 16), entryDonation: { ok: v.ok, why: v.why || null }, rowOwnerNow: toHex(now.entryId).slice(0, 16) }));
    assert.equal(v.ok, false, `the entry's donation stood on outputs gift ${kept.id.slice(0, 16)} already paid; the row now names ${toHex(now.entryId).slice(0, 16)}: one payment, a gift and an entry's donation`);
  } finally { await s.close(); }
});

test('an entry is not taken on donation outputs a kept item purchase already paid', async () => {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  try {
    const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: ITEMS_VERSION };
    const NODES = Array.from({ length: 7 }, (_, i) => ({ key: (i + 1).toString(16).padStart(2, '0').repeat(32), rounds: 1 }));
    const TO = 1792090683000n, FROM = TO - BigInt(SERVED_WINDOW_MS);
    const SERVED = { fromMs: FROM, toMs: TO, nodes: NODES, root: 'ab'.repeat(32) };
    const { outputs } = purchaseOutputs({ priceSat: 500n, servedKeys: NODES.map((n) => n.key), networkSet: SET, gameSet: SET });
    const outs = outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
    const port = fedHolding(outs);
    const body = { gameDevPubkey: MANIFEST.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, playerPubkey: PLAYER, federationId: b32(0xfe),
      txid: TXID, servedFromMs: FROM, servedToMs: TO, servedRoot: b32(0xab), outputs: outs, boughtAtMs: TO + 60000n };
    const p = { ...body, signature: schnorr.sign(purchaseId(body), SECRET) };
    const kept = await keepItemPurchase({ p, manifest: MANIFEST, networkSet: SET, gameSet: SET, served: SERVED, port, db: s.d.round.db, verify,
      keepDonations: (rows) => s.d.round.putDonationOutputs(rows), legacyImage: true });
    assert.deepEqual([kept.ok, kept.kept], [true, 'new'], kept.why);
    // an entry whose one donation output is the purchase's output to developer key 0x11
    const dev = outs.find((o) => toHex(o.pk) === toHex(pk33(0x11)));
    const ENTRY = b32(0xee);
    const v = await verifyDonationOutputs({ round: s.d.round, port, entryIdBytes: ENTRY, federationId: b32(0xfe),
      entry: { roundId: b32(0x01), playerPubkey: PLAYER, donationMsat: dev.msat, donationOutpoints: [{ txid: TXID, outIdx: BigInt(dev.outIdx) }] },
      recipients: [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 10000 }] });
    console.log('  FACTS:', JSON.stringify({ purchase: kept.id.slice(0, 16), entryDonation: { ok: v.ok, why: v.why || null } }));
    assert.equal(v.ok, false, `the entry's donation stood on the output purchase ${kept.id.slice(0, 16)} already paid: the item's developer share is the entry's donation too`);
  } finally { await s.close(); }
});
