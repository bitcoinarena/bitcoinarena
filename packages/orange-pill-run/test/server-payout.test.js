// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3248 pot split, #3250 X placement, bounty, sign-off; #3249 disqualify recalculates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, openRound, paidAttempt, keypair, logOf, at, MIN } from './server-helpers.mjs';
import { shares, splitFor } from '../server/opr-payout.mjs';

/** A round with players of the given press counts (score = 10 x presses); placed[i] links a verified X account; ln[i] saves a Lightning address (#3250). */
async function played(counts, placed = counts.map(() => true), { extraAttempts = 0, ln = placed.map((x) => x === true) } = {}) {
  const w = world({ start: '2026-11-23T01:00:00Z' }); const r = await openRound(w);
  const ps = counts.map(() => keypair());
  for (const [i, p] of ps.entries()) {
    if (placed[i] === true) w.link(p.pk); else if (placed[i] === 'unverified') w.link(p.pk, false);
    if (ln[i]) assert.equal((await w.opr.saveLnAddress(p.pk, `player${i}@walletofsatoshi.com`)).ok, true);
    const a = await paidAttempt(w, p.pk, r.id); w.clock.add(60000);
    assert.equal(w.opr.submit(p.pk, { attempt: a.attempt, token: a.token, log: logOf(counts[i], undefined, 37 + i) }).ok, true);
  }
  for (let k = 0; k < extraAttempts; k++) await paidAttempt(w, ps[0].pk, r.id);
  return { w, r, ps };
}
const endRound = async (w, r) => { w.clock.set(r.end_ms); await w.opr.tick(); w.clock.add(60 * MIN); await w.opr.tick(); };
const rowsOf = (w, r, kind) => (w.opr.listsOf(r.id).find((l) => l.kind === kind) || { rows: null }).rows;

test('#3248 split rules: 1 -> 100, 2 -> 60/40, 3+ -> 50/30/20; whole sats, the remainder to rank 1', () => {
  assert.deepEqual(splitFor(1), [100]); assert.deepEqual(splitFor(2), [60, 40]); assert.deepEqual(splitFor(7), [50, 30, 20]);
  assert.deepEqual(shares(700, [50, 30, 20]), [350, 210, 140]);
  assert.deepEqual(shares(333, [50, 30, 20]), [168, 99, 66]);
  assert.deepEqual(shares(101, [60, 40]), [61, 40]);
});
