// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT opr-a9-2-1: every refused submit that keeps its log (wrong game version, no replay, too fast) runs runFeatures - a full replay of the
// round's level with the hazard look-ahead (sim.botInput) on every step, up to 10,800 steps - on the service's one thread, at submit time.
// A wrong-version submit of 20 bytes ({ v: 'x', presses: [] }) is refused at once and still costs that whole replay. The address caps let one
// address (an IPv6 /64) open 100 first attempts from fresh keys per minute (#3598/#3755), and nothing bounds the /64s of one /48: a stranger's
// /48 buys the service's thread for as long as they like, and every honest start, submit and board read waits behind it.
// SAFE: one network's refused submits within one minute cost the service a bounded, small share of its thread.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as sim from '../src/sim/index.js';
import { checkLevel } from '../src/level-check.mjs';
import { createOpr } from '../server/opr-service.mjs';
import { keypair } from './server-helpers.mjs';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/candles-30d.json', import.meta.url)));

test('AUDIT opr-a9-2-1: one IPv6 /48 sending instant wrong-version submits from fresh keys holds the service thread for many seconds a minute', async () => {
  const day = fx.days[fx.days.length - 1];
  let t = Date.parse('2026-11-22T10:00:00Z');
  // the service process's own sim (opr-server.mjs): runLog and the bot likelihood's newWorld / stepWorld / botInput
  const realSim = { GAME_VERSION: sim.GAME_VERSION, buildLevel: sim.buildLevel, runLog: sim.runLog, newWorld: sim.newWorld, stepWorld: sim.stepWorld, botInput: sim.botInput, MAX_STEPS: sim.MAX_STEPS };
  const opr = createOpr({ now: () => t, sim: realSim, fetchCandles: async () => day.candles, checkLevel, invoices: null, chain: null, log: () => {},
    cfg: { showTest: true, entrySats: 0, daily: false, adminSha: createHash('sha256').update('x').digest('hex') } });
  const made = opr.testRound({ minutes: 60, chartDay: day.day });
  assert.equal(made.ok, true, made.why);
  await opr.tick(); await opr.tick();
  const r = opr.roundRow(made.round.id);
  assert.equal(r.state, 'ready');
  // one stranger, one /48: two of its 65,536 /64s, 100 fresh keys each, all within one minute of the service's clock
  let spent = 0, refused = 0, opened = 0;
  for (const net of ['2001:db8:77:1::5', '2001:db8:77:2::5']) {
    for (let i = 0; i < 100; i++) {
      const k = keypair();
      const s = await opr.startAttempt(k.pk, { round: r.id, ip: net });
      if (!s.ok) continue;
      opened++;
      const t0 = performance.now();
      const out = opr.submit(k.pk, { attempt: s.attempt, token: s.token, log: { v: 'x', presses: [] } }, { ip: net });
      spent += performance.now() - t0;
      if (!out.ok && /wrong game version/.test(out.why)) refused++;
    }
    t += 100;
  }
  assert.equal(opened, 200, 'every first attempt of a fresh key opened');
  assert.equal(refused, 200, 'each refused at once as the wrong game version');
  console.log(`200 instant 20-byte refusals from one /48 cost ${Math.round(spent)} ms of the service thread (${(spent / 200).toFixed(1)} ms each)`);
  // the /48 has 65,536 such /64s: at this rate 13 of them (about 2,600 submits a minute) keep the one thread busy all the time
  assert.ok(spent < 2000, `one /48's refused submits of one minute took ${Math.round(spent)} ms of the service's one thread (2 of its 65,536 /64s)`);
});
