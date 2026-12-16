// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit opr a10-1-1 (gap in #3748, the #3374 lockout again): for a key's FIRST attempt of a round, ipFull counts the address's KEPT runs
// (KEPT = 'scored'/'awaiting', opr-service.mjs ipFull first-attempt branch) and refuses once they reach ipAttemptsShare x max_attempts (10).
// #3748 made a run count only once it took its game time - but the game ships its own scripted player (src/sim bot.js botInput + recordLog),
// so a stranger behind a shared public IPv4 (CGNAT, cafe/campus Wi-Fi) records a finishing bot run of the day's level, opens 10 attempts from
// two free keys AT ONCE, waits the run's game time (well under a minute) and submits the same bot log to all 10. Ten scored runs: every other
// player on that address is refused "this address opened all the attempts it may in this round" for the rest of the 24-hour daily round.
// The real simulation and level check are used (fixtures/candles-30d.json); the doors are the ones POST /attempt and POST /submit call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as sim from '../src/sim/index.js';
import { checkLevel } from '../src/level-check.mjs';
import { createOpr } from '../server/opr-service.mjs';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/candles-30d.json', import.meta.url)));

test('a stranger on a shared IPv4 who submits 10 scripted bot runs in parallel does not keep the honest players there out of the daily round', async () => {
  const day = fx.days[fx.days.length - 1];
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: { GAME_VERSION: sim.GAME_VERSION, buildLevel: sim.buildLevel, runLog: sim.runLog, newWorld: sim.newWorld, stepWorld: sim.stepWorld, botInput: sim.botInput, MAX_STEPS: sim.MAX_STEPS },
    fetchCandles: async () => day.candles, checkLevel, log: () => {}, cfg: { entrySats: 0 } });   // the defaults: free daily rounds, 5 attempts, ipAttemptsShare 2; no chain (opens on its level)
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23'); assert.equal(r.state, 'ready');
  // the stranger's bot run of the public level (the level is handed out with every attempt; the scripted player ships with the game)
  const L = sim.buildLevel(JSON.parse(r.candles), JSON.parse(r.seed), r.game_version);
  let bot = null;
  for (const c of sim.BOT_CONFIGS) { const { log } = sim.recordLog(L, (w) => sim.botInput(w, { ...c })); const res = sim.runLog(L, log); if (res.finished) { bot = { log, res }; break; } }
  assert.ok(bot, 'a scripted player finishes the level');
  const shared = '198.51.100.23';
  const opened = [];
  for (const pk of [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')]) {
    // ruling #4438 (2) (kanban #4368): one open attempt per key - the stranger's further parallel starts are refused, not opened
    for (let k = 0; k < 5; k++) {
      const s = await opr.startAttempt(pk, { round: r.id, ip: shared });
      if (k === 0) { assert.ok(s.ok, s.why); opened.push({ pk, s }); } else assert.equal(s.ok, false, `key ${pk.slice(0, 8)} opened a second attempt while its first is open`);
    }
  }
  const waitedMs = Math.ceil((bot.res.steps * 1000) / 60) + 1000;   // the run's own game time: the #3748 cost, paid once for all 10 runs
  t += waitedMs;
  for (const { pk, s } of opened) {
    const out = await opr.submitChecked(pk, { attempt: s.attempt, token: s.token, log: bot.log }, { ip: shared });
    assert.equal(out.ok, true, out.why); assert.equal(out.state, 'scored');
  }
  t += 60000;
  const honest = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: shared });
  t += 12 * 3600000;
  const later = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: shared });
  assert.ok(honest.ok && later.ok, `an honest player's first attempt is refused because a stranger on its address submitted 10 scripted bot runs at once after waiting ${Math.round(waitedMs / 1000)} s once: "${honest.why}" (12 h later still: "${later.why}")`);
});
