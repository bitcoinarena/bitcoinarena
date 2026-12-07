// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3248: paid attempts, 5 a round, the 10-minute window, the last 5 minutes, the pot.
// kanban #4368: these tests open a key's attempts side by side; ruling #4438 (2)'s one open attempt per key is tested in audit-opr-a10-1-1
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, openRound, paidAttempt, keypair, logOf, at, MIN } from './server-helpers.mjs';

test('#3248 submit within 10 minutes; later the attempt is closed with 0', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z', cfg: { openAttemptsPerKey: 99 } });
  const r = await openRound(w);
  const p = keypair();
  const a = await paidAttempt(w, p.pk, r.id);
  assert.equal(a.deadlineMs - a.startedMs, 10 * MIN);
  w.clock.add(10 * MIN + 1);
  const s = w.opr.submit(p.pk, { attempt: a.attempt, token: a.token, log: logOf(5) });
  assert.equal(s.ok, false); assert.match(s.why, /10 minutes/);
  assert.equal(w.opr.boardOf(r.id).length, 0);
});

test('#3248 the round closes on time: the board freezes, unsubmitted runs time out', async () => {
  const w = world({ start: '2026-11-23T10:00:00Z', cfg: { openAttemptsPerKey: 99 } });
  const r = await openRound(w);
  const p = keypair(), q = keypair();
  const a = await paidAttempt(w, p.pk, r.id); w.clock.add(30000);
  assert.equal(w.opr.submit(p.pk, { attempt: a.attempt, token: a.token, log: logOf(4) }).ok, true);
  w.clock.set(at('2026-11-23T23:54:00Z'));
  const b = await paidAttempt(w, q.pk, r.id);
  w.clock.set(at('2026-11-24T00:00:00Z')); await w.opr.tick();
  assert.equal(w.opr.roundRow(r.id).state, 'closed');
  assert.equal(w.opr.submit(q.pk, { attempt: b.attempt, token: b.token, log: logOf(9) }).ok, false);
  assert.deepEqual(w.opr.boardOf(r.id).map((x) => x.total), [40]);
  // the next day's round is made at the same tick
  assert.ok(w.opr.roundRow('2026-11-24'));
});
