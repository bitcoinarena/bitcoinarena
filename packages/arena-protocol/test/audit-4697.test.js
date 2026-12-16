// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4697 (wf20 d1-game-donate-1): a hostile game author's donation set of 300 keys stands (cap 2048), so the page's split before payment
// (giftOutputs / purchaseOutputsReserves) answers more than 255 outputs and the wallet pays them - and only then the record
// (encodeDonationGift / encodePurchase, at most 255 outputs) refuses: the player's sats are gone, no seat can ever keep the record.
// SAFE: whatever split a game's set gives before payment is one the record can carry - the split refuses, or the record encodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { donationSetStands, donationSetId } from '../src/donation.js';
import { giftOutputs, encodeDonationGift, GIFT_TO_BOTH, GIFT_TO_GAME } from '../src/donation-gift.js';
import { purchaseOutputsReserves, encodePurchase } from '../src/purchase.js';

function point() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  const j = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(j.x, 'base64url'), y = Buffer.from(j.y, 'base64url');
  return new Uint8Array(Buffer.concat([Buffer.from([(y[31] & 1) ? 3 : 2]), x]));
}
function setOf(n) {
  const base = Math.floor(10000 / n);
  return Array.from({ length: n }, (_, i) => ({ recipientPk: point(), shareBps: base + (i === 0 ? 10000 - base * n : 0), label: `k${i}` }));
}
const b32 = (v) => new Uint8Array(32).fill(v);

test('a hostile game set of 300 keys stands and is hosted (set id computes)', () => {
  const gameSet = setOf(300);
  assert.equal(donationSetStands(gameSet).ok, true);
  assert.equal(donationSetId(gameSet).length, 32);
});

test('gift to a game: the split the page pays is a split the gift record can carry', () => {
  const gameSet = setOf(300);
  const totalMsat = 1000n * 1000n;   // 1000 sat, a popup choice
  let outs = null;
  try { outs = giftOutputs({ totalMsat, recipients: gameSet }); } catch { outs = null; }   // refusing before payment is safe
  if (!outs) return;
  // the page pays `outs` (wallet.paySubmit) and only then builds the record from what the federation holds
  const record = { target: GIFT_TO_GAME, gameDevPubkey: b32(7), gameName: 'hostile', donor: b32(1), federationId: b32(2), txid: b32(3), totalMsat,
    outputs: outs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), atMs: 1n, origin: 'app:hostile' };
  assert.doesNotThrow(() => encodeDonationGift(record), `the page paid ${outs.length} outputs and the record of that payment cannot be encoded`);
});

test('gift inside the app (half to the protocol devs): the paid split is a split the record can carry', () => {
  const gameSet = setOf(300), networkSet = setOf(3);
  const totalMsat = 1000n * 1000n;
  let outs = null;
  try { outs = giftOutputs({ totalMsat, networkSet, gameSet }); } catch { outs = null; }
  if (!outs) return;
  const record = { target: GIFT_TO_BOTH, gameDevPubkey: b32(7), gameName: 'hostile', donor: b32(1), federationId: b32(2), txid: b32(3), totalMsat,
    outputs: outs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), atMs: 1n, origin: 'app:hostile' };
  assert.doesNotThrow(() => encodeDonationGift(record), `the page paid ${outs.length} outputs (the protocol devs' half among them) and the record cannot be encoded`);
});

test('item of the hostile game: the paid purchase split is a split the purchase record can carry', () => {
  const gameSet = setOf(300), networkSet = setOf(3);
  const reserveKey = point();
  const served = Array.from({ length: 7 }, (_, i) => Buffer.from(b32(10 + i)).toString('hex'));
  let built = null;
  try { built = purchaseOutputsReserves({ priceSat: 10000, servedKeys: served, networkSet, gameSet, devsPct: 40, reserveKey }); } catch { built = null; }
  if (!built) return;
  const record = { gameDevPubkey: b32(7), gameName: 'hostile', itemId: 'sword', priceSat: 10000, devsPct: 40, playerPubkey: b32(1), federationId: b32(2), txid: b32(3),
    servedFromMs: 1n, servedToMs: 2n, servedRoot: b32(4), outputs: built.outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), boughtAtMs: 3n,
    gameId: b32(5), reserveKey };
  assert.doesNotThrow(() => encodePurchase(record), `the buyer paid ${built.outputs.length} outputs and the purchase record cannot be encoded`);
});
