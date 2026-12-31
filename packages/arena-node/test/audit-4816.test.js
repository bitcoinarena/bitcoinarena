// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4816 (wf20 e0-longrun-attest 2): the #4290 hourly sweep of price_ends reads only `SELECT DISTINCT round FROM price_ends LIMIT 4096` - the
// first 4096 rounds in key (hex) order - and drops those no longer held. tidy()'s own drop reaches only a round that is finished
// (end + W) AND already gone from the store; an unused round is pruned a day later (end + W + claim window), so every unused price
// round's ends rely on this sweep. Once the seat holds 4096 rounds with ends whose ids sort low (used rounds are kept forever; a day of
// unused grid rounds besides), the sweep sees only those held rounds every hour and the ends of every pruned round whose id sorts
// after them are never deleted: price_ends grows with uptime again (gap in #4290).
// Safe behaviour: every round no longer held loses its ends, however many held rounds come before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { toHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed } from '../src/price-feed.js';

test('price_ends sweep drops the ends of a pruned round even with 4096 held rounds before it', () => {
  const secret = new Uint8Array(32).fill(7);
  const db = new DatabaseSync(':memory:');
  const held = new Set();
  const round = { identity: { secret, pubkey: schnorr.getPublicKey(secret) }, get pubkey() { return this.identity.pubkey; }, db,
    get: (id) => (held.has(toHex(id)) ? { contract: new Uint8Array(0), state: 0, closed_ms: null } : null), openRounds: () => [] };
  const feed = new PriceFeed(round, { now: () => 1791700000000, log: () => {} });
  const put = db.prepare('INSERT INTO price_ends (round, k, tick, cents, sigs) VALUES (?, ?, 0, 8297000, ?)');
  // 4096 held rounds (used rounds the seat keeps forever, or a day of not-yet-pruned grid rounds) whose ids sort low
  for (let i = 0; i < 4096; i++) {
    const rh = '0' + i.toString(16).padStart(6, '0') + 'a'.repeat(57);
    held.add(rh); put.run(rh, 0, '[]'); put.run(rh, 40, '[]');
  }
  // ten rounds transcript-prune dropped since (the store answers nothing for them), ids sorting after the held ones
  const gone = Array.from({ length: 10 }, (_, i) => 'f' + i.toString(16).padStart(6, '0') + 'b'.repeat(57));
  for (const rh of gone) { put.run(rh, 0, '[]'); put.run(rh, 40, '[]'); }
  // a pass of the hourly sweep goes through the table in pieces, one a tidy (kanban #8378)
  let calls = 0;
  do { feed.tidy(); calls++; } while (feed.endsSweeping && calls < 10);
  assert.equal(feed.endsSweeping, false, `the pass is not over after ${calls} tidies`);
  const left = Number(db.prepare("SELECT COUNT(*) AS n FROM price_ends WHERE round LIKE 'f%'").get().n);
  assert.equal(left, 0, `${left} price_ends rows of ${gone.length} rounds the seat no longer holds are kept: the sweep only ever reads the first 4096 rounds`);
});
