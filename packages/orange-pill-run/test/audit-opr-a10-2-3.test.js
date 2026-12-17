// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit opr a10-2-3 (find-only), gap in #3598 (made worse by #3755): never-played attempts are bounded per caller address (ipKey: one IPv6 /64)
// and, since #3755, only over the last minute. Nothing bounds them per network or per round: one stranger's IPv6 /48 opens 100 never-played
// first attempts a minute from each of its 65,536 /64s, from fresh free keys (one POST /attempt each, nothing submitted). Every row stays in the
// round, and two reads on the hot paths scan all of the round's attempt rows: the ipCrowd count of every scored submit (WHERE round AND ip - no
// index has ip) and publicBoard's attempts-per-player count (paid_ms IS NOT NULL - a free attempt is paid at its start). Each attempt insert is a
// store write, so the stranger's stream also keeps GET /board from its kept answer: every board read and every honest submit pays for every row.
// The safe behaviour: one network's never-played attempts of a round stay bounded (as #3598 meant: "the rows of one address stay bounded"), so an
// honest player's submit and the public board cost the same with or without the stranger.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48, logOf } from './server-helpers.mjs';

test("one IPv6 /48's never-played first attempts of a round stay bounded, and an honest submit and the board do not pay for them", async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0 } });   // the defaults: free daily rounds, ipUnplayedShare 10, ipUnplayedWindowMs 60 s
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23');
  // the honest baseline: one player's scored submit and a board build on a quiet round
  const timeHonest = () => {
    const pk = randomBytes(32).toString('hex');
    const s = opr.startAttempt(pk, { round: r.id, ip: '203.0.113.9' });
    return s.then((a) => { assert.ok(a.ok, a.why); t += 20000; const t0 = performance.now(); const out = opr.submit(pk, { attempt: a.attempt, token: a.token, log: logOf(30) }, { ip: '203.0.113.9' });
      const ms = performance.now() - t0; assert.ok(out.ok, out.why); return ms; });
  };
  const timeBoard = () => { const t0 = performance.now(); opr.publicBoard(r.id); return performance.now() - t0; };
  const quietSubmit = await timeHonest(), quietBoard = timeBoard();
  // the stranger: 25 minutes, each minute 100 POST /attempt from each of 24 /64s of 2001:db8:4400::/48 (fresh keys, nothing submitted) -
  // 60,000 asks, 30 times the bound below (kanban #3919 round 10: 120 /64s, 300,000 asks, ran past the suite's 180 s per file on the test machine)
  let opened = 0;
  for (let m = 0; m < 25; m++) {
    for (let n = 0; n < 24; n++) {
      const ip = `2001:db8:4400:${(m * 24 + n).toString(16)}::1`;
      for (let i = 0; i < 100; i++) { const s = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip }); if (s.ok) opened++; }
    }
    t += 60000;
  }
  const rows = opr.db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND ip LIKE '2001:db8:4400:%'").get(r.id).n;
  // the honest player again: best of three, to keep the measure fair
  let busySubmit = Infinity, busyBoard = Infinity;
  for (let k = 0; k < 3; k++) { busySubmit = Math.min(busySubmit, await timeHonest()); busyBoard = Math.min(busyBoard, timeBoard()); }
  const msg = `one /48 opened ${opened} never-played attempts in 25 minutes (${rows} rows of the round); an honest scored submit took ${busySubmit.toFixed(1)} ms `
    + `(quiet: ${quietSubmit.toFixed(1)} ms) and a board build ${busyBoard.toFixed(1)} ms (quiet: ${quietBoard.toFixed(1)} ms)`;
  console.log(msg);
  // ruling #4438 (3) (kanban #4378): at most unplayedNetRows (2,000) never-played rows per network and round
  assert.ok(rows <= 2000, `one IPv6 /48's never-played attempts of the round are not bounded: ${msg}`);
});
