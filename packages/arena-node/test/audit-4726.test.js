// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4726 (audit wf20 c1 outsider/census 4, P5): presence-book.js closeOf() keeps the seating close and census root of EVERY round id it is asked
// about in two Maps (`closes`, `roots`) that are never pruned - also of a round this seat does not hold (null, null). POST /presence
// (4,096 lines a request, no bond, no limit per asker) asks it for every PRESENT that verifies; a PRESENT is signed by the node it names,
// so a stranger signs 4,096 PRESENTs under its own throwaway key for 4,096 invented round ids per request: each adds two Map entries for
// good. The seat's memory grows with every request until a restart. (The verify answers are kept in a bounded 16,384 map; these are not.)
// SAFE: what a seat remembers about round ids it does not hold is bounded - after many invented rounds the first one is no longer kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presenceBook } from '../src/presence-book.js';
import { signPresent } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('POST /presence: invented round ids under a stranger\'s own signature are not remembered without bound', () => {
  const db = new DatabaseSync(':memory:');
  let gets = 0; const asked = new Set();
  const round = { db, pubkey: schnorr.getPublicKey(new Uint8Array(32).fill(1)), get: (rid) => { gets++; asked.add(toHex(rid)); return null; }, now: () => Date.now() };
  // the stranger's PRESENTs are signed by the key they name, its own: they verify (stubbed here for speed - a real signature verifies the same)
  const presence = presenceBook({ round, roster: {}, verify: () => true });
  const attacker = schnorr.getPublicKey(new Uint8Array(32).fill(7));
  const N = 100_000;   // ~25 requests of 4,096 lines
  const first = randomBytes(32);
  const heap0 = process.memoryUsage().heapUsed;
  for (let i = 0; i < N; i++) {
    const rid = i === 0 ? first : randomBytes(32);
    const r = presence.takeProof(signPresent({ roundId: rid, role: 'game', nodePubkey: attacker }, () => new Uint8Array(64)), null);
    assert.equal(r.ok, false);
  }
  const heap1 = process.memoryUsage().heapUsed;
  assert.equal(gets, N, 'each invented round was looked up once');
  // ask for the first invented round again: a bounded memory has dropped it and reads the store again
  gets = 0;
  presence.takeProof(signPresent({ roundId: first, role: 'game', nodePubkey: attacker }, () => new Uint8Array(64)), null);
  console.log(`${N} invented rounds (about ${Math.ceil(N / 4096)} POST /presence bodies): heap +${((heap1 - heap0) / 1048576).toFixed(1)} MiB; the first one still kept: ${gets === 0}`);
  assert.equal(gets, 1, `after ${N} invented round ids the first is still held in memory: nothing bounds closes/roots`);
});
