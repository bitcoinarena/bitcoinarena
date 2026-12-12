// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4567 (wf20 c0-page-nostr-1, gap in #2833): ONE SEAT'S COPY OF A REAL ZAP ROW UNDER A FEDERATION THE TAB HOLDS NO WALLET IN MAKES collectZaps THROW
// AFTER THE REFUND. The #2833 branch (a version waiting in another federation) calls keepSeen(), collecting and keepCollecting(), which are not
// defined in identity.js: the real zap is refunded into the wallet, then a ReferenceError ends the pass - nothing collected is returned (no
// "Zap received" / "Referral" history row, no referral total), arena.zaps.collected is not written, and every outpoint after it waits for the
// next pass. Safe: the pass finishes and reports the zap as collected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { collectZaps } from '../src/identity.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test('audit-4567 (wf20-c0-page-nostr-1): one seat\'s copy of a referral payout under a federation with no wallet does not abort the collect pass', async () => {
  const A = 'aa'.repeat(32), X = 'ee'.repeat(32);   // A: the tab's wallet and the payout's real federation; X: one seat's made-up copy
  const OUT = `${'cd'.repeat(32)}:1`;
  const real = { outpoint: OUT, federationId: A, amountMsat: '210000', item: 'website' };
  const forged = { outpoint: OUT, federationId: X, amountMsat: '210000', item: 'website' };
  const SEATS = ['https://s1.example', 'https://s2.example', 'https://s3.example', 'https://liar.example'];
  const fetcher = async (u) => new Response(JSON.stringify({ donations: [u.startsWith('https://liar') ? forged : real] }), { status: 200 });
  const store = mem(); store.setItem('arena.player.seed', 'ab'.repeat(32));
  const keep = mem();
  const refunded = [];
  const clientA = { refund: async (txid, vout) => { refunded.push(`${txid}:${vout}`); return JSON.stringify({ accepted: refunded.length === 1, stored_before: refunded.length === 1 ? 'x' : null }); } };
  let p1, err = null;
  try { p1 = await collectZaps({ storage: store, keep, curve, clients: new Map([[A, clientA]]), seats: SEATS, fetcher }); } catch (e) { err = e; }
  console.log('  MEASURED:', JSON.stringify({ refunded, threw: err && `${err.name}: ${err.message}`, collectedKey: keep.getItem('arena.zaps.collected'), referralKey: keep.getItem('arena.zaps.referral') }));
  assert.equal(err, null, `collectZaps threw after the federation accepted the refund (${refunded.length} refund): ${err && err.message}`);
  assert.equal(p1.collected.length, 1);
  assert.equal(p1.referral.msat, '210000');
  // and the next pass: the contract is spent now - the payout is still counted as this wallet's referral earning
  const p2 = await collectZaps({ storage: store, keep, curve, clients: new Map([[A, clientA]]), seats: SEATS, fetcher });
  assert.equal(p2.referral.msat, '210000');
});
