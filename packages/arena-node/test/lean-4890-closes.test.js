// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4890: presence-book's remembered seating closes were bounded by #4686 at 16,384 and dropped all at once when full. The return tick
// (every 30 s) walks every round stored in the last 4 days - ~18,000 on the testnet4 seats - so the memory was emptied inside each walk and
// every round's row and contract was read and decoded again, every 30 s: ~10 % of a seat's thread in a CPU profile of seat 2 (2026-12-13).
// SAFE: a round of the window is read once; junk lookups for invented rounds stay bounded and never push the window's rounds out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presenceBook } from '../src/presence-book.js';
import { signPresent } from '../../arena-protocol/src/seating.js';

test('the return tick reads each stored round of the window once, also past 16,384 rounds and under a flood of invented ids', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state INTEGER, opened_ms INTEGER)');
  const now = Date.now();
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  db.exec('BEGIN'); for (let i = 0; i < 20000; i++) put.run(randomBytes(32), new Uint8Array(1), now); db.exec('COMMIT');
  let gets = 0;
  const round = { db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: () => { gets++; return null; }, now: () => now };
  const presence = presenceBook({ round, roster: {}, verify: () => false });
  // the tick walks only while a claim names its key: this one does, so every call below walks
  db.prepare('INSERT INTO absent_claims (root, claim, kept_ms) VALUES (?, ?, 0)').run('ab'.repeat(32), JSON.stringify({ claims: [{ node: '00'.repeat(32) }] }));
  presence.roundsToReturn('00'.repeat(32), now);
  assert.equal(gets, 20000, 'the first walk reads each round once');
  gets = 0;
  presence.roundsToReturn('00'.repeat(32), now);
  assert.equal(gets, 0, `the second walk read ${gets} rounds again`);
  // a stranger's PRESENTs for invented rounds: each is looked up, none pushes the window's rounds out
  const node = schnorr.getPublicKey(new Uint8Array(32).fill(7));
  for (let i = 0; i < 40000; i++) presence.takeProof(signPresent({ roundId: randomBytes(32), role: 'game', nodePubkey: node }, () => new Uint8Array(64)), null);
  gets = 0;
  presence.roundsToReturn('00'.repeat(32), now);
  assert.equal(gets, 0, `after the flood the walk read ${gets} rounds again`);
});
