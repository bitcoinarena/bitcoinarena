// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT opr-a9-2-2 (gap in #3747): the near-copy hold compares two logs press by press at the same INDEX (nearLogs: x[i] against y[i]). The leader's
// best run is a public replay (#3336). A stranger who inserts ONE extra short press early in it - where the sim ignores it (the replay scores the
// same) - shifts every later press by one index: nearly no pair is 'within 2 steps', the copy lands in no near group, gets no nearCopy flag and
// no review, and its hash differs (no sameLog). With any small gain on top (one more coin, a hit avoided - a local search with the public sim),
// it takes rank 1 and the bounty row unheld, as before #3747.
// SAFE: a copy of another player's earlier scored run that only adds one press is held for review (nearCopy or sameLog), as #3747 holds one
// that appends a press.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as sim from '../src/sim/index.js';
import { checkLevel } from '../src/level-check.mjs';
import { createOpr, DEFAULTS } from '../server/opr-service.mjs';
import { nearLogs } from '../server/opr-botscore.mjs';
import { keypair, world, openRound, logOf, MIN } from './server-helpers.mjs';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/candles-30d.json', import.meta.url)));

test('AUDIT opr-a9-2-2 real sim: the leader\'s run with one harmless press inserted replays to the same score and is not held as a copy', async () => {
  const day = fx.days[fx.days.length - 1];
  let t = Date.parse('2026-11-22T10:00:00Z');
  const realSim = { GAME_VERSION: sim.GAME_VERSION, buildLevel: sim.buildLevel, runLog: sim.runLog, newWorld: sim.newWorld, stepWorld: sim.stepWorld, botInput: sim.botInput, MAX_STEPS: sim.MAX_STEPS };
  const opr = createOpr({ now: () => t, sim: realSim, fetchCandles: async () => day.candles, checkLevel, invoices: null, chain: null, log: () => {},
    cfg: { showTest: true, entrySats: 0, daily: false, adminSha: createHash('sha256').update('x').digest('hex') } });
  const made = opr.testRound({ minutes: 60, chartDay: day.day });
  assert.equal(made.ok, true, made.why);
  await opr.tick(); await opr.tick();
  const r = opr.roundRow(made.round.id);
  const L = sim.buildLevel(day.candles, checkLevel(day.candles, r.id).seed, r.game_version);
  const { log } = sim.recordLog(L, (w) => sim.botInput(w, { ...sim.BOT_CONFIGS[0] }));   // the leader's run, public as /replay/<id>
  const want = sim.runLog(L, log);
  // the copier: one 1-step press put into a free gap between two of the first presses, kept where the replay scores the same
  let copy = null;
  for (let i = 0; i + 1 < log.presses.length && !copy; i++) {
    const [, u] = log.presses[i], [d2] = log.presses[i + 1];
    for (let s = u + 1; s + 1 < d2 && !copy; s++) {
      const c = { v: log.v, presses: [...log.presses.slice(0, i + 1), [s, s + 1], ...log.presses.slice(i + 1)] };
      const x = sim.runLog(L, c);
      if (x.total === want.total && x.steps === want.steps && x.deaths === want.deaths) copy = { c, at: i };
    }
  }
  assert.ok(copy, 'a harmless insertion exists');
  // With alignment-based nearLogs (kanban #3955), an inserted press no longer evades detection by index shift (pre-fix witness asserted false).
  assert.equal(nearLogs(log, copy.c), true, 'nearLogs sees the copy even with an inserted press shifting later indices');
  const play = async (p, l) => { const s = await opr.startAttempt(p.pk, { round: r.id }); assert.equal(s.ok, true, s.why);
    t += Math.ceil(want.steps / 60) * 1000 + 2000; const x = opr.submit(p.pk, { attempt: s.attempt, token: s.token, log: l }); assert.equal(x.ok, true, x.why); return x; };
  const leader = keypair(), copier = keypair();
  const a = await play(leader, log), b = await play(copier, copy.c);
  assert.equal(b.score.total, a.score.total, 'the copy scores what the leader scored');
  const row = (id) => { const x = opr.db.prepare('SELECT review, flags, near_rep FROM attempts WHERE id = ?').get(id); return { ...x, flags: JSON.parse(x.flags) }; };
  const cp = row(b.attempt);
  assert.ok(cp.flags.nearCopy || cp.flags.sameLog || cp.review === 'pending',
    `the leader's public run with one press inserted after press ${copy.at} of ${log.presses.length} is no copy to the service: review ${cp.review}, flags ${JSON.stringify(cp.flags)}, near group ${cp.near_rep === a.attempt ? 'the leader\'s' : 'its own'}`);
});

test('AUDIT opr-a9-2-2 front insertion: a copy with one press inserted at the front (scoring just above) is flagged nearCopy and held for review', async () => {
  // the a8-2-1 scenario of #3747 with the extra press put first instead of last (adapted for #3927: daily prize/bounty retired; nearCopy review stays)
  const w = world({ start: '2026-11-23T01:00:00Z', cfg: { entrySats: DEFAULTS.entrySats } });
  const r = await openRound(w);
  const run = async (kp, log) => { const s = await w.opr.startAttempt(kp.pk, { round: r.id }); assert.equal(s.ok, true, s.why); w.clock.add(60000);
    const out = await w.opr.submitChecked(kp.pk, { attempt: s.attempt, token: s.token, log }, {}); assert.equal(out.ok, true, out.why); return s.attempt; };
  const leader = keypair(), rival = keypair(), copier = keypair();
  const lg = logOf(30);
  const best = await run(leader, lg);
  const rv = await run(rival, logOf(28));
  assert.ok(lg.presses[0][0] >= 3);
  const cp = await run(copier, { v: lg.v, presses: [[0, 1], ...lg.presses] });
  const row = (id) => { const x = w.opr.db.prepare('SELECT state, review, flags, near_rep FROM attempts WHERE id = ?').get(id); return { ...x, flags: JSON.parse(x.flags) }; };
  assert.equal(row(cp).state, 'scored', 'the copy is scored, not refused');
  assert.equal(row(cp).review, 'pending', `the front-inserted copy is held for review (got ${JSON.stringify(row(cp))})`);
  assert.equal(row(cp).flags.nearCopy, best, 'the copy points to the leader\'s original run');
  assert.equal(row(cp).near_rep, best, 'the copy lands in the leader\'s near group');
  assert.equal(row(best).review, 'none', 'the leader\'s original run keeps its review');
  assert.equal(row(best).flags.nearCopied, 1, 'the leader counts its near copy');
  assert.equal(row(rv).review, 'none', 'a distinct run is not flagged');
  w.clock.set(w.opr.roundRow(r.id).end_ms); await w.opr.tick();
  w.clock.add(61 * MIN); await w.opr.tick();
  assert.equal(w.opr.listsOf(r.id).length, 0, 'kanban #3927: no payout list');
});
