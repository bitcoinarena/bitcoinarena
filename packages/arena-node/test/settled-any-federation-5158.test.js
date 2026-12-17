// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5158: GET /settled (round.js settledSince) read settled rounds from lock_settlements only. A round that takes any federation has no
// row there - each federation's part of its settlement is a fed_lock_settlements row (putFedLockSettlement) - so such a round was listed only
// as 'NONE' at its close (the #3791 listing of locks that came back without a settlement) and never at its settlement: a settlement more than
// 7 days after its close was not listed at all. Safe behaviour: it is listed at its settlement's time with its settlement's state, as a
// one-federation round is, and no longer as 'NONE' once it has a settlement row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, CLOSED } from '../src/store.js';
import { Round } from '../src/round.js';

const hex = (b) => Buffer.from(b).toString('hex');
const rid = (n) => { const r = new Uint8Array(32); r[0] = n; r[31] = 0x58; return r; };

function store(now) {
  const box = { t: now };
  const round = new Round(openStore(':memory:'), () => box.t);
  round.db.exec('PRAGMA foreign_keys = OFF');
  return { round, box };
}
const closed = (round, id, closedMs, refundPk) => {
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(Buffer.from(id), Buffer.from([1]), CLOSED, closedMs - 1000, closedMs);
  round.db.prepare('INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .run(Buffer.from(id.map((x) => x ^ 0xff)), Buffer.from(id), `${'cd'.repeat(32)}:0`, JSON.stringify({ refundPk }), 'ef'.repeat(32), closedMs - 500);
};
const b = new Uint8Array(4).fill(1);

test('kanban #5158: an any-federation round is listed at its settlement time with its state, and no longer as NONE at its close', () => {
  const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
  const { round, box } = store(T0);
  const any = rid(1), refundPk = '02' + 'aa'.repeat(32);
  closed(round, any, T0, refundPk);
  // before any settlement row: the #3791 listing, 'NONE' at its close
  box.t = T0 + 1000;
  assert.deepEqual(round.settledSince(T0 - 60000).map((r) => [hex(r.roundId), r.state, r.madeMs]), [[hex(any), 'NONE', T0]]);
  // the split names two federations; both parts settle an hour later (no lock_settlements row: the any-federation path writes none)
  round.putFedLockSplit(any, ['11'.repeat(32), '22'.repeat(32)]);
  box.t = T0 + 3600000;
  round.putFedLockSettlement({ roundId: any, federation: '11'.repeat(32), txid: 'a1'.repeat(32), message: b, signature: b, state: 'ACCEPTED', why: '' });
  box.t = T0 + 3600000 + 5000;
  round.putFedLockSettlement({ roundId: any, federation: '22'.repeat(32), txid: 'a2'.repeat(32), message: b, signature: b, state: 'ACCEPTED', why: '' });
  assert.equal(round.lockSettlement(any), null, 'the any-federation round has no lock_settlements row');
  const listed = round.settledSince(T0 - 60000).map((r) => [hex(r.roundId), r.state, r.madeMs, r.refunds]);
  assert.deepEqual(listed, [[hex(any), 'ACCEPTED', T0 + 3600000 + 5000, [refundPk]]], 'listed once, at its settlement, ACCEPTED');
  // asked from after its close but before its settlement: still named (by its settlement)
  assert.deepEqual(round.settledSince(T0 + 60000).map((r) => hex(r.roundId)), [hex(any)]);
  // asked from after its settlement: not named again
  assert.deepEqual(round.settledSince(T0 + 3600000 + 6000), []);
});

test('kanban #5158: a settlement more than 7 days after the close is still listed; one federation\'s part pending is SUBMITTING', () => {
  const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  const { round, box } = store(T0);
  const late = rid(2);
  closed(round, late, T0, '02' + 'bb'.repeat(32));
  round.putFedLockSplit(late, ['11'.repeat(32), '22'.repeat(32)]);
  box.t = T0 + 8 * 24 * 3600000;
  round.putFedLockSettlement({ roundId: late, federation: '11'.repeat(32), txid: 'b1'.repeat(32), message: b, signature: b, state: 'ACCEPTED', why: '' });
  const since = box.t - 7 * 24 * 3600000;   // what GET /settled asks at most
  assert.deepEqual(round.settledSince(since).map((r) => [hex(r.roundId), r.state]), [[hex(late), 'SUBMITTING']]);
});

test('kanban #5158: a one-federation round is listed as before', () => {
  const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
  const { round, box } = store(T0);
  const one = rid(3);
  closed(round, one, T0, '02' + 'cc'.repeat(32));
  box.t = T0 + 1000;
  assert.deepEqual(round.settledSince(T0 - 60000).map((r) => r.state), ['NONE']);
  box.t = T0 + 60000;
  round.putLockSettlement({ roundId: one, txid: 'c1'.repeat(32), message: b, signature: b, state: 'ACCEPTED', why: '' });
  assert.deepEqual(round.settledSince(T0 - 60000).map((r) => [hex(r.roundId), r.state, r.madeMs]), [[hex(one), 'ACCEPTED', T0 + 60000]]);
});
