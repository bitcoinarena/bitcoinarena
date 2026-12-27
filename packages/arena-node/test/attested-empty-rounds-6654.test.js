// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6654: THE ATTESTED SWEEP ASKED ROUNDS NOBODY WAS IN TO SETTLE, FOR EVER. Measured 2026-12-23 at a seat: 11,911 attested rounds back to October,
// 9,237 of them closed for more than a week without an entry or a lock, each asked every 30 min and eight times in the first hour after a restart.
// SAFE: only a closed round without an entry and without a stake lock leaves the sweep, and only three weeks after its close (lock-expiry.js: a lock runs up to about 14 days).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Round } from '../src/round.js';
import { openStore, OPEN, CLOSED } from '../src/store.js';
import { emptyRoundDone, EMPTY_ROUND_DONE_MS } from '../src/settle-backoff.js';

const id = (n) => Buffer.alloc(32, n), NOW = 1798012800000, OLD = NOW - EMPTY_ROUND_DONE_MS, DAY = 86400000;

function store() {
  const db = openStore(), round = new Round(db, () => NOW);
  const put = (n, state, closedMs) => db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(id(n), Buffer.alloc(4), state, 1, closedMs);
  put(1, CLOSED, OLD); put(2, CLOSED, OLD + 1); put(3, OPEN, null); put(4, CLOSED, OLD - DAY); put(5, CLOSED, OLD - DAY);
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(id(104), id(4), Buffer.alloc(4), 1);
  // a lock whose entry never came: every column the table demands is filled, whatever it is
  const cols = db.prepare('PRAGMA table_info(stake_locks)').all().filter((c) => c.name === 'round_id' || c.pk || (c.notnull && c.dflt_value === null));
  db.prepare(`INSERT INTO stake_locks (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map((c) => (c.name === 'round_id' ? id(5) : /BLOB/i.test(c.type) ? id(105) : /INT/i.test(c.type) ? 1 : 'x')));
  return round;
}

test('#6654 a closed round with no entry and no lock is done three weeks after its close', () => {
  const round = store(), done = (n) => emptyRoundDone(round.emptyClosedMs(id(n)), NOW);
  assert.equal(done(1), true, 'closed three weeks ago, nobody in it');
  assert.equal(done(2), false, 'a millisecond short of three weeks');
  assert.equal(done(3), false, 'still open');
  assert.equal(done(9), false, 'not held here');
});

test('#6654 a round with an entry or a stake lock is asked on, however old', () => {
  const round = store();
  assert.equal(round.emptyClosedMs(id(4)), null, 'an entry');
  assert.equal(round.emptyClosedMs(id(5)), null, 'a stake lock without its entry');
  assert.equal(emptyRoundDone(null, NOW), false);
});
