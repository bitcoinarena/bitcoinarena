// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3954 (ruling 2026-11-29): a submit of a well-formed log of the round's game version that is sent at once after POST /attempt is
// refused as too fast. It was replayed to its end first (up to 10,800 steps): about 13 ms of the service's one thread for a long log, so one
// IPv6 /48's fresh keys still bought seconds of the thread a minute. The replay now stops at the step the time since the attempt's start
// allows. These tests check the cost bound and that the verdict and the score are exactly those of the full replay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as sim from '../src/sim/index.js';
import { checkLevel } from '../src/level-check.mjs';
import { createOpr } from '../server/opr-service.mjs';
import { keypair } from './server-helpers.mjs';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/candles-30d.json', import.meta.url)));
const SLACK_MS = 1000;   // cfg.fastSlackMs default

async function setUp() {
  const day = fx.days[fx.days.length - 1];
  const clock = { t: Date.parse('2026-11-22T10:00:00Z') };
  const realSim = { GAME_VERSION: sim.GAME_VERSION, buildLevel: sim.buildLevel, runLog: sim.runLog, newWorld: sim.newWorld, stepWorld: sim.stepWorld, botInput: sim.botInput, MAX_STEPS: sim.MAX_STEPS };
  const opr = createOpr({ now: () => clock.t, sim: realSim, fetchCandles: async () => day.candles, checkLevel, invoices: null, chain: null, log: () => {},
    cfg: { showTest: true, entrySats: 0, daily: false, adminSha: createHash('sha256').update('x').digest('hex') } });
  const made = opr.testRound({ minutes: 60, chartDay: day.day });
  assert.equal(made.ok, true, made.why);
  await opr.tick(); await opr.tick();
  const r = opr.roundRow(made.round.id);
  assert.equal(r.state, 'ready');
  const L = sim.buildLevel(JSON.parse(r.candles), JSON.parse(r.seed), r.game_version);
  return { opr, r, L, clock };
}

// a long, well-formed log: a short press every 7 steps over the whole 180 s (1,542 presses)
function longLog(version) {
  const presses = []; for (let d = 0; d + 3 < sim.MAX_STEPS; d += 7) presses.push([d, d + 3]);
  return { v: version, presses };
}

test('#3954 one /48 sending a long log at once after POST /attempt from fresh keys costs the service thread little', async () => {
  const { opr, r, L, clock } = await setUp();
  const log = longLog(r.game_version);
  const full = sim.runLog(L, log);
  assert.ok(full.steps >= 3000, `the log replays for ${full.steps} steps - long enough to matter`);
  let spent = 0, refused = 0, opened = 0;
  for (const net of ['2001:db8:77:1::5', '2001:db8:77:2::5']) {
    for (let i = 0; i < 100; i++) {
      const k = keypair();
      const s = await opr.startAttempt(k.pk, { round: r.id, ip: net });
      if (!s.ok) continue;
      opened++;
      const t0 = performance.now();
      const out = opr.submit(k.pk, { attempt: s.attempt, token: s.token, log }, { ip: net });
      spent += performance.now() - t0;
      if (!out.ok && /faster than the run's game time/.test(out.why)) refused++;
    }
    clock.t += 100;
  }
  assert.equal(opened, 200, 'every first attempt of a fresh key opened');
  assert.equal(refused, 200, 'each refused at once as too fast');
  console.log(`200 instant too-fast submits of a ${log.presses.length}-press log (${full.steps} steps) cost ${Math.round(spent)} ms (${(spent / 200).toFixed(2)} ms each)`);
  assert.ok(spent < 2000, `one /48's instant too-fast submits took ${Math.round(spent)} ms of the service's one thread`);
});

test('#3954 the capped replay gives the full replay\'s verdict and score on both sides of the run\'s game time', async () => {
  const { opr, r, L, clock } = await setUp();
  const log = { v: r.game_version, presses: sim.recordLog(L, (w) => sim.botInput(w, { ...sim.BOT_CONFIGS[0] })).log.presses };
  const full = sim.runLog(L, log);
  const gameMs = (full.steps * 1000) / 60;
  assert.ok(full.steps > 600, `the bot's run lasts ${full.steps} steps`);
  // waits around the boundary (time since the start + slack vs the game time), each on a fresh key; a refused one names a lower bound
  let n = 0;
  for (const [wait, tooFast] of [[0, true], [gameMs - SLACK_MS - 500, true], [gameMs - SLACK_MS - 20, true], [gameMs - SLACK_MS + 20, false], [gameMs + 5000, false]]) {
    const k = keypair(), ip = `2001:db8:99:${(++n).toString(16)}::1`;
    const s = await opr.startAttempt(k.pk, { round: r.id, ip });
    assert.equal(s.ok, true, s.why);
    clock.t += Math.max(0, Math.round(wait));
    const out = opr.submit(k.pk, { attempt: s.attempt, token: s.token, log }, { ip });
    if (tooFast) {
      assert.equal(out.ok, false, `wait ${Math.round(wait)} ms: refused`);
      assert.match(out.why, /faster than the run's game time \(more than \d+ s\)/);
    } else {
      assert.equal(out.ok, true, `wait ${Math.round(wait)} ms: ${out.why}`);
      assert.equal(out.score.steps, full.steps, 'scored on the whole run');
      assert.equal(out.score.total, full.total, 'the full replay\'s score');
      assert.equal(out.score.finished, !!full.finished);
    }
    clock.t += 1000;
  }
});
