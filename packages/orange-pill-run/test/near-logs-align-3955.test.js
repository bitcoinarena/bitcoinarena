// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3955 (audit opr a9-2-2): nearLogs aligns presses by order-preserving matching instead of array index,
// and placeNear trims post-end presses (matching #3613) before bucketing and comparing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as sim from '../src/sim/index.js';
import { checkLevel } from '../src/level-check.mjs';
import { createOpr } from '../server/opr-service.mjs';
import { nearLogs } from '../server/opr-botscore.mjs';
import { keypair, logOf } from './server-helpers.mjs';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/candles-30d.json', import.meta.url)));

test('#3955 nearLogs catches insertions, deletions, and combined insert+delete anywhere while remaining symmetric', () => {
  const base = logOf(30);
  const ps = base.presses;
  // Insert at front, middle, end
  const insFront = { v: base.v, presses: [[0, 1], ...ps] };
  const midGap = ps[14][1] + 2;
  const insMid = { v: base.v, presses: [...ps.slice(0, 15), [midGap, midGap + 1], ...ps.slice(15)] };
  const lastEnd = ps[ps.length - 1][1] + 10;
  const insEnd = { v: base.v, presses: [...ps, [lastEnd, lastEnd + 2]] };
  // Delete at front, middle
  const delFront = { v: base.v, presses: ps.slice(1) };
  const delMid = { v: base.v, presses: [...ps.slice(0, 12), ...ps.slice(13)] };
  // Same length: insert at front + delete at end (shifts every middle press by 1 index)
  const shiftAll = { v: base.v, presses: [[0, 1], ...ps.slice(0, -1)] };
  // Small jitter (+/- 2 steps in start and hold) PLUS front insertion
  const jitterAndIns = { v: base.v, presses: [[0, 1], ...ps.map(([d, u], i) => [d + (i % 3) - 1, u + ((i + 1) % 3) - 1])] };

  for (const [name, variant] of [
    ['insFront', insFront], ['insMid', insMid], ['insEnd', insEnd],
    ['delFront', delFront], ['delMid', delMid], ['shiftAll', shiftAll], ['jitterAndIns', jitterAndIns],
  ]) {
    assert.equal(nearLogs(base, variant), true, `${name}: nearLogs(base, variant)`);
    assert.equal(nearLogs(variant, base), true, `${name}: nearLogs(variant, base) symmetric`);
  }

  // Same-start-step decoy press before a real press (would break naive greedy two-pointer in one direction)
  const clean = { v: 'opr-6', presses: Array.from({ length: 12 }, (_, i) => [10 + i * 30, 18 + i * 30]) };
  const tricky = { v: 'opr-6', presses: [[10, 11], [12, 20], ...clean.presses.slice(1)] };
  assert.equal(nearLogs(clean, tricky), true, 'tricky same-start-step decoy (forward)');
  assert.equal(nearLogs(tricky, clean), true, 'tricky same-start-step decoy (reverse)');
});

test('#3955 nearLogs rejects genuinely distinct runs, length mismatches beyond 5%, and <90% overlap', () => {
  const base = logOf(30);
  // Outside 5% length window (30 vs 28)
  assert.equal(nearLogs(base, logOf(28)), false);
  // Different spacing (completely different run of same length)
  assert.equal(nearLogs(base, logOf(30, base.v, 45)), false);
  // Global time shift of 5 steps (> 2)
  const shifted = { v: base.v, presses: base.presses.map(([d, u]) => [d + 5, u + 5]) };
  assert.equal(nearLogs(base, shifted), false);
  // Too few presses (< 10)
  assert.equal(nearLogs(logOf(9), logOf(9)), false);
  // 4 of 30 presses moved far away -> 26/30 = 86.7% < 90%
  const fourOff = { v: base.v, presses: base.presses.map(([d, u], i) => (i < 4 ? [d + 10, u + 10] : [d, u])) };
  assert.equal(nearLogs(base, fourOff), false);
  // 3 of 30 presses moved far away -> 27/30 = 90.0% >= 90%
  const threeOff = { v: base.v, presses: base.presses.map(([d, u], i) => (i < 3 ? [d + 10, u + 10] : [d, u])) };
  assert.equal(nearLogs(base, threeOff), true);
});

test('#3955 placeNear trims presses after run end (#3613) so tweaked copy + trailing post-end presses is still flagged nearCopy', async () => {
  const day = fx.days[fx.days.length - 1];
  let t = Date.parse('2026-11-22T10:00:00Z');
  const realSim = { GAME_VERSION: sim.GAME_VERSION, buildLevel: sim.buildLevel, runLog: sim.runLog, newWorld: sim.newWorld, stepWorld: sim.stepWorld, botInput: sim.botInput, MAX_STEPS: sim.MAX_STEPS };
  const opr = createOpr({
    now: () => t, sim: realSim, fetchCandles: async () => day.candles, checkLevel, invoices: null, chain: null, log: () => {},
    cfg: { showTest: true, entrySats: 0, daily: false, adminSha: createHash('sha256').update('x').digest('hex') },
  });
  const made = opr.testRound({ minutes: 60, chartDay: day.day });
  assert.equal(made.ok, true, made.why);
  await opr.tick(); await opr.tick();
  const r = opr.roundRow(made.round.id);
  const L = sim.buildLevel(day.candles, checkLevel(day.candles, r.id).seed, r.game_version);
  const { log } = sim.recordLog(L, (w) => sim.botInput(w, { ...sim.BOT_CONFIGS[0] }));
  const want = sim.runLog(L, log);
  // Insert 1 harmless press early (so sameLog is false) AND pad 8 presses after want.steps (outside the 5% raw length window!)
  let inner = null;
  for (let i = 0; i + 1 < log.presses.length && !inner; i++) {
    const [, u] = log.presses[i], [d2] = log.presses[i + 1];
    for (let s = u + 1; s + 1 < d2 && !inner; s++) {
      const c = { v: log.v, presses: [...log.presses.slice(0, i + 1), [s, s + 1], ...log.presses.slice(i + 1)] };
      const x = sim.runLog(L, c);
      if (x.total === want.total && x.steps === want.steps && x.deaths === want.deaths) inner = c;
    }
  }
  assert.ok(inner);
  const tail = Array.from({ length: 8 }, (_, k) => [want.steps + 10 + k * 5, want.steps + 12 + k * 5]);
  const padded = { v: log.v, presses: [...inner.presses, ...tail] };

  const play = async (p, l) => {
    const s = await opr.startAttempt(p.pk, { round: r.id }); assert.equal(s.ok, true, s.why);
    t += Math.ceil(want.steps / 60) * 1000 + 2000;
    const x = opr.submit(p.pk, { attempt: s.attempt, token: s.token, log: l }); assert.equal(x.ok, true, x.why);
    return x;
  };
  const leader = keypair(), copier = keypair();
  const a = await play(leader, log);
  const b = await play(copier, padded);
  const cp = opr.db.prepare('SELECT review, flags, near_rep FROM attempts WHERE id = ?').get(b.attempt);
  const flags = JSON.parse(cp.flags);
  assert.equal(cp.review, 'pending', `padded copy must be held for review (${JSON.stringify(cp)})`);
  assert.equal(flags.nearCopy, a.attempt, 'padded copy matches the leader after trimming post-end presses');
  assert.equal(cp.near_rep, a.attempt);
});
