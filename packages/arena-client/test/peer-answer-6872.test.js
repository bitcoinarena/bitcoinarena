// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6872 (#6135): one node's malformed answer is left out, the others count.
// a22 g2s7x0-crypto-donate-2: ONE SEAT'S /donations ROW WITH AN OBJECT THAT HAS NO USABLE toString ENDS EVERY collectZaps PASS.
// The per-seat try checks outpoint, federationId and amountMsat only; versionOf then runs String(d.item) / String(d.playerKey) outside it, so
// item {"toString":1} throws a TypeError out of collectZaps before any refund. The page runs it once a minute and only logs the error: no zap,
// referral payout or leaderboard payout is collected while that seat answers.
// Safe: the malformed row costs only itself; the zap the honest seat lists is collected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { collectZaps } from '../src/identity.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const F = 'fe'.repeat(32);
const REAL = `${'cd'.repeat(32)}:0`;
const honestRow = { outpoint: REAL, federationId: F, amountMsat: '21000', item: null };
const client = { refund: async (txid, outIdx) => (`${txid}:${outIdx}` === REAL
  ? JSON.stringify({ accepted: true, txid: 'f0'.repeat(32) }) : JSON.stringify({ accepted: false, stored_before: null })) };
async function pass(hostileRows) {
  const s = mem(); s.setItem('arena.player.seed', 'ab'.repeat(32));
  const fetcher = async (u) => new Response(JSON.stringify({ donations: new URL(u).host === 'hostile.example' ? hostileRows : [honestRow] }), { status: 200 });
  const seats = ['https://hostile.example', ...[1, 2, 3, 4, 5, 6].map((n) => `https://honest-${n}.example`)];
  return collectZaps({ storage: s, keep: mem(), curve, clients: new Map([[F, client]]), seats, fetcher });
}

test('control: the zap is collected when the hostile seat lists nothing', async () => {
  assert.equal((await pass([])).totalMsat, '21000');
});

for (const field of ['item', 'playerKey']) {
  test(`one seat's row whose ${field} has no usable toString does not stop the player's zaps being collected`, async () => {
    let got = null, err = null;
    try { got = await pass([{ outpoint: `${'ee'.repeat(32)}:1`, federationId: F, amountMsat: '1000', [field]: { toString: 1 } }]); } catch (e) { err = e; }
    assert.equal(err && `${err.name}: ${err.message}`, null, 'collectZaps threw on one seat\'s row, six honest seats list the real zap');
    assert.equal(got.totalMsat, '21000');
  });
}
