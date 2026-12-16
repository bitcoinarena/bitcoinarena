// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAKE SEEN AND ITS TICK IN ONE COMMIT (kanban #4942): putStakeSeen writes stake_seen and stake_seen_tick. A stop between them left
// the stake seen with no tick, and the next call kept the old seen time but took the tick at a new instant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x11), E1 = b32(0x21);

test('#4942 putStakeSeen: a throw at the tick row leaves no stake_seen row', () => {
  const now = 1_790_000_000_000;
  const r = new Round(openStore(':memory:'), () => now, { plugins: HOSTED });
  r.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(Buffer.from(RID), Buffer.from('round'), now);
  r.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(E1), Buffer.from(RID), Buffer.from('entry'), now);
  r.db.exec(`CREATE TRIGGER fail_tick BEFORE INSERT ON stake_seen_tick BEGIN SELECT RAISE(ABORT, 'injected between the writes'); END`);
  assert.throws(() => r.putStakeSeen({ entryId: E1, paidMsat: 1000n, atMs: now }), /injected/);
  assert.equal(r.stakeSeen(E1), null, 'the stake_seen row rolled back with its tick');
  r.db.exec('DROP TRIGGER fail_tick');
  r.putStakeSeen({ entryId: E1, paidMsat: 1000n, atMs: now });
  assert.ok(r.stakeSeen(E1), 'written whole once the tick row can land');
  assert.equal(r.stakeSeenTick(E1), 0);
});
