// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A WRITE-AHEAD RECORD IS ON THE DISK BEFORE ITS EFFECT (kanban #4948): the store runs synchronous = NORMAL, and a record written right
// before something leaves the seat must commit at FULL. Which writes were durable was decided in the writer by a state-name string, so a
// SENDING row (persisted before the gateway is asked) and a lock fate (persisted before a share leaves) committed at NORMAL. Each check
// reads the sync level at the moment the row is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x11), E1 = b32(0x21);
const FULL = 2, NORMAL = 1;

/** The synchronous level each run of a statement whose SQL matches `re` ran at. */
function levelsAt(db, re) {
  const seen = [];
  const prepare = db.prepare;
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!re.test(sql)) return st;
    return { run: (...a) => { seen.push(Number(Object.values(prepare('PRAGMA synchronous').get())[0])); return st.run(...a); } };
  };
  return seen;
}
function seeded() {
  const now = 1_790_000_000_000;
  const round = new Round(openStore(':memory:'), () => now, { plugins: HOSTED });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(Buffer.from(RID), Buffer.from('round'), now);
  round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(E1), Buffer.from(RID), Buffer.from('entry'), now);
  round.putSendPlan({ entryId: E1, roundId: RID, attempt: 0, address: 'winner@example.com', invoice: 'lntbs1invoice', paymentHash: 'ab'.repeat(32),
    invoiceMsat: 98000n, payoutMsat: 98000n, owedMsat: 98000n, gatewayUrl: 'https://gw.example/', gatewayPk: '02' + 'cd'.repeat(32), expiration: 700,
    why: 'the winner\'s invoice stands' });
  return round;
}

test('#4948 markSend: a send the caller marks write-ahead (SENDING before the gateway is asked) commits at FULL; the store stays NORMAL', () => {
  const round = seeded();
  const levels = levelsAt(round.db, /^UPDATE winnings_sends SET state/);
  assert.equal(round.markSend({ entryId: E1, attempt: 0, state: 'SENDING', why: 'the gateway is asked next', durable: true }), true);
  assert.deepEqual(levels, [FULL]);
  assert.equal(Number(Object.values(round.db.prepare('PRAGMA synchronous').get())[0]), NORMAL, 'and NORMAL again after it');
});

test('#4948 putLockFate: a lock fate (persisted before the ack, share or forfeit leaves) commits at FULL', () => {
  const round = seeded();
  const levels = levelsAt(round.db, /^INSERT OR IGNORE INTO lock_fates/);
  assert.equal(round.putLockFate({ outpoint: `${'aa'.repeat(32)}:0`, roundId: RID, state: 'CLAIMING', why: 'the settlement claims it' }), true);
  assert.deepEqual(levels, [FULL]);
});
