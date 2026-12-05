// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 outsider-client 1 (gap of #2428 / #3949 at the player's own door): a stranger with no bond zaps a player's identity
// key 5,000 times at GIFT_MIN_SAT (1 sat each, POST /donation-gift, checked against the federation and kept by every seat). The
// seats answer GET /donations?key= with the OLDEST 5,000 rows (round.js donationsFor: ORDER BY verified_ms, outpoint LIMIT 5000)
// and never delete a player key's rows (the page sends no /donations/read receipt); the page always asks since=0
// (identity.js collectZaps). From then on every later zap or leaderboard payout to that key is in no seat's answer, so the
// page never collects it - the pre-expired payout contract can be spent only by that player's page, and the sats stay there.
// Safe behaviour: a real zap kept after the stranger's 5,000 dust zaps (already collected) is collected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { collectZaps, ZAPS_COLLECTED_KEY } from '../src/identity.js';
import { Round } from '../../arena-node/src/round.js';
import { openStore } from '../../arena-node/src/store.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const curve = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null }; };
const F = 'fe'.repeat(32);
const txidOf = (i) => (i + 1).toString(16).padStart(64, '0');

async function scenario(DUST) {
  const storage = mem(); storage.setItem('arena.player.seed', 'ab'.repeat(32));
  const keep = mem();
  // the player's zap key, as collectZaps derives it
  const none = await collectZaps({ storage, keep, curve, clients: new Map(), seats: [], fetcher: async () => new Response('{}') });
  const key = none.key;
  // one seat's store, as the seat keeps every verified gift output (keepDonationGift -> putDonationOutputs)
  let clock = 1_700_000_000_000;
  const round = new Round(openStore(':memory:'), () => clock);
  const row = (i, msat) => ({ outpoint: { txid: fromHex(txidOf(i)), outIdx: 0n }, entryId: fromHex(txidOf(i)), roundId: new Uint8Array(32),
    federationId: fromHex(F), recipientPk: fromHex(key), amountMsat: msat, contractId: `c${i}`, senderOnContract: true, image: 'cd'.repeat(32), item: 'zap' });
  for (let i = 0; i < DUST; i++) { clock += 1; round.putDonationOutputs([row(i, 1000n)]); }   // the stranger's dust zaps, 1 sat each
  clock += 60_000;
  const REAL = 9999;
  round.putDonationOutputs([row(REAL, 500_000_000n)]);                                          // a fan's 500,000 sat zap, later
  // the page already collected the stranger's 5,000 dust zaps (they are its own money now)
  keep.setItem(ZAPS_COLLECTED_KEY, JSON.stringify(Array.from({ length: DUST }, (_, i) => `${txidOf(i)}:0`)));
  // every seat answers GET /donations as server.js does: round.donationsFor(key, since)
  const fetcher = async (url) => {
    const u = new URL(url);
    return new Response(JSON.stringify({ key: u.searchParams.get('key'), donations: round.donationsFor(u.searchParams.get('key'), Number(u.searchParams.get('since') || 0)) }), { status: 200 });
  };
  const spent = new Set();
  const client = { refund: async (txid, vout) => { const o = `${txid}:${vout}`; if (spent.has(o)) return JSON.stringify({ accepted: false, stored_before: null }); spent.add(o); return JSON.stringify({ accepted: true }); } };
  const got = new Set();
  for (let p = 0; p < 5; p++) {
    const r = await collectZaps({ storage, keep, curve, clients: new Map([[F, client]]), seats: ['https://a.example', 'https://b.example', 'https://c.example'], fetcher });
    for (const c of r.collected) got.add(c.outpoint);
  }
  return { got: got.has(`${txidOf(REAL)}:0`), listed: round.donationsFor(key, 0).length };
}

test('honest path: a real zap after 100 collected dust zaps is collected', async () => {
  const r = await scenario(100);
  assert.ok(r.got, 'not collected');
});

test('a real zap sent after a stranger\'s 5,000 one-sat zaps (all collected) is still collected', async () => {
  const r = await scenario(5000);
  assert.ok(r.got, `the 500,000 sat zap kept after 5,000 dust zaps was never collected in 5 passes (each seat lists ${r.listed} of 5001 rows, the newest left out)`);
});
