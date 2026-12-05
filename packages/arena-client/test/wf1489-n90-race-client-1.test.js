// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 n90-race-client-1: TWO OVERLAPPING ZAP PASSES OF ONE PLAYER BOOK A MADE-UP /donations ROW AS COLLECTED (a bypass of #2803).
// The page runs collectZaps from setInterval(60 s) with no in-flight guard, and every tab of the browser runs its own; all share
// arena.zaps.collecting (#3607). Pass A writes its mark for a row one seat made up (no contract behind it) and awaits the refund. Pass B
// starts in that window: it reads A's live mark as "begun by an earlier pass" (`begun`), its own refund finds no contract (stored_before
// null), and the made-up row is booked as collected - a Referral of the seat's own amount in the wallet history and the referral total.
// Safe: a mark another pass is still holding is not proof of an accepted refund; a row whose every refund finds no contract is never booked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { collectZaps } from '../src/identity.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const tick = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test('n90-race-client-1: a made-up zap row is never booked as collected by a pass overlapping another pass of the same browser', async () => {
  const F = 'aa'.repeat(32), OUT = `${'ef'.repeat(32)}:0`;
  const row = { outpoint: OUT, federationId: F, amountMsat: '5000000000000', item: 'website' };   // 5,000,000 sat Referral, no contract
  const fetcher = async () => new Response(JSON.stringify({ donations: [row] }), { status: 200 });
  const store = mem(); store.setItem('arena.player.seed', 'ab'.repeat(32));
  const keep = mem();
  let releaseA = null, calls = 0;
  // the lock client: no contract at this outpoint - every refund answers stored_before null. Pass A's refund is slow (the federation round trip).
  const client = { refund: async () => {
    calls++;
    if (calls === 1) await new Promise((r) => { releaseA = r; });
    return JSON.stringify({ accepted: false, stored_before: null });
  } };
  const clients = new Map([[F, client]]);
  const pA = collectZaps({ storage: store, keep, curve, clients, seats: ['https://liar.example'], fetcher });
  await tick();
  assert.ok(releaseA, 'pass A is inside its refund call');
  // the next interval tick (or another tab of this player) starts pass B while A's refund is in flight
  const pB = collectZaps({ storage: store, keep, curve, clients, seats: ['https://liar.example'], fetcher });
  await tick();
  releaseA();
  const [a, b] = await Promise.all([pA, pB]);
  console.log('  MEASURED:', JSON.stringify({ a: { collected: a.collected.length, spent: a.spent.length }, b: { collected: b.collected.length, spent: b.spent.length }, referral: b.referral }));
  assert.equal(a.collected.length, 0);
  assert.equal(b.collected.length, 0, `the made-up row was booked as collected by the overlapping pass: ${JSON.stringify(b.collected)} (referral ${b.referral.msat} msat)`);
  assert.equal(b.referral.msat, '0');
});
