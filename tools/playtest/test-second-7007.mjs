// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The second player drives only when both games hold their frames (kanban #7007); the two ways of the pilot.
import test from 'node:test'; import assert from 'node:assert/strict';
import { driveSecond } from './second.mjs';
import { warmRoute } from './warm.mjs';
import { quiet, USUAL, QUIET } from './quiet.mjs';
import { plan, stateFrom, DRIVE_AT } from './ahead.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keysFor, keysBack, steerRun, WAY_A, WAY_B, WAY_LOSE } from './steer.mjs';
import { skillMustPay } from './money.mjs';

const mine = { pg: 'pg', f: 'frame-b' }, at = { ctx: {}, aFrame: () => 'frame-a', log: () => {}, find: async () => mine, stepMs: 1, aMs: 20, loadMs: 20 };
test('#7007 both games hold their frames: the second player drives by the second way', async () => {
  let got = null;
  const r = await driveSecond({ ...at, fps: async () => 45, run: async (o) => { got = o; return { end: 'DELIVERED' }; } });
  assert.equal(r.drove, true); assert.deepEqual(r.fps, [45, 45]); assert.equal(got.way, WAY_B); assert.equal(got.f, 'frame-b');
});
test('#7007 either game under 30 frames, not asked, or not loaded: he drives nothing', async () => {
  const run = async () => { throw new Error('must not drive'); };
  assert.equal((await driveSecond({ ...at, fps: async (f) => (f === 'frame-a' ? 29 : 60), run })).drove, false);
  assert.equal((await driveSecond({ ...at, fps: async (f) => (f === 'frame-b' ? 12 : 60), run })).drove, false);
  assert.equal((await driveSecond({ ...at, aFrame: () => null, fps: async () => 60, run })).drove, false);
  assert.match((await driveSecond({ ...at, find: async () => null, fps: async () => 60, run })).why, /did not load/);
});
test('#7007 the two ways turn to the middle at their own places', () => {
  const s = { x: 70, z: 70, heading: 90 };
  assert.deepEqual(keysFor(s, 1, WAY_A), ['ArrowUp', 'ArrowRight']);
  assert.deepEqual(keysFor(s, 1, WAY_B), ['ArrowUp']);
});
test('#7007 two who drive: under the minimum beside one who qualified and a third who failed, only the own stake', () => {
  const settlement = { stakesMsat: [90000], paidMsat: [90000] };
  assert.deepEqual(skillMustPay({ outcome: 'DELIVERED', score: '5', minScore: 100000, netMsat: 90000, settlement }), { okMsat: [90000] });
});
test('#7581 the second player who loses by plan is given that way and turns back the way he came', async () => {
  let got = null;
  await driveSecond({ ...at, way: WAY_LOSE, fps: async () => 45, run: async (o) => { got = o; return { end: 'WRECKED' }; } });
  assert.equal(got.way, WAY_LOSE);
  assert.deepEqual(keysBack({ heading: 90 }), ['ArrowUp', 'ArrowLeft']);
  assert.deepEqual(keysBack({ heading: 200 }), ['ArrowUp', 'ArrowRight']);
  assert.deepEqual(keysBack({ heading: 270 }), ['ArrowUp']);
});
test('#7581 a run by that way turns back after 20 m, says so, and its answer carries the plan', async () => {
  const xs = [-88, -86, -70, -67, -75]; let i = 0, t = 100; const down = [], logs = [];
  const f = { locator: () => ({ focus: async () => {}, boundingBox: async () => null }), evaluate: async () => (i < xs.length
    ? { x: xs[i++], z: 0, heading: 90, cargo: 65536, score: 0, state: 0, tick: t++, w: 100, h: 100 } : { x: -80, z: 0, heading: 200, cargo: 0, score: 0, state: 2, tick: t++, w: 100, h: 100 }) };
  const pg = { keyboard: { down: async (k) => down.push(k), up: async () => {} }, mouse: { click: async () => {} } };
  const out = await steerRun({ pg, f, log: (...a) => logs.push(a.join(' ')), everyMs: 1, way: WAY_LOSE });
  assert.equal(out.byPlan, true); assert.equal(out.end, 'WRECKED');
  assert.ok(logs.some((l) => /turns back on purpose/.test(l)), logs.join('\n')); assert.ok(down.includes('ArrowLeft'));
  assert.equal((await steerRun({ pg, f, log: () => {}, everyMs: 1, way: WAY_B })).byPlan, undefined);
});
test('#7581 a held file is served from the copy and counted, any other one goes to the network', async () => {
  const held = 'a'.repeat(64), other = 'b'.repeat(64); let handler = null; const out = [];
  const served = await warmRoute({ route: async (re, fn) => { handler = fn; } }, 'd', { read: (p) => (p === 'd/types.json' ? JSON.stringify({ [held]: 'application/wasm' }) : Buffer.from('xyz')) });
  const route = (h) => ({ request: () => ({ url: () => `https://node.example/asset/${h}` }), continue: () => out.push('net'), fulfill: (r) => out.push(r.headers['content-type']) });
  handler(route(other)); handler(route(held));
  assert.deepEqual(out, ['net', 'application/wasm']); assert.deepEqual(served, { n: 1, bytes: 3 });
});
test('#7581 with a pilot that looks ahead, its keys are the ones held, and the old rule before its first answer', async () => {
  let t = 100, x = -88, asked = 0; const down = [];
  const f = { locator: () => ({ focus: async () => {}, boundingBox: async () => null }), evaluate: async (fn) => (fn.name === 'snapIn' ? { tick: t, i32: [] }
    : { x: (x += 1.5), z: 0, heading: 90, cargo: 65536, score: 0, state: asked >= 3 ? 2 : 0, tick: t++, w: 100, h: 100 }) };
  const pg = { keyboard: { down: async (k) => down.push(k), up: async () => {} }, mouse: { click: async () => {} } };
  const out = await steerRun({ pg, f, log: () => {}, everyMs: 2, ahead: async () => { asked++; return ['ArrowRight']; } });
  assert.ok(down.includes('ArrowRight'), down.join(',')); assert.ok(out.ahead.answers >= 1, JSON.stringify(out.ahead));
});
test('#7581 the queue has the room of 9 for the drive and its own again after it, the case mark is kept', () => {
  const d = mkdtempSync(join(tmpdir(), 'q-')), slots = join(d, 'slots.py'), mark = join(d, 'case.running'), was = `room = ${USUAL} if fresh else below\n`;
  writeFileSync(slots, was);
  assert.equal(quiet({ slots, mark }, true), true); assert.ok(readFileSync(slots, 'utf8').includes(QUIET)); assert.ok(existsSync(mark));
  assert.equal(quiet({ slots, mark }, false), true); assert.equal(readFileSync(slots, 'utf8'), was); assert.ok(existsSync(mark));
  assert.equal(quiet({ slots, mark }, false), false);
});
test('#7581 the first seconds are planned from the state before the first tick, and lead the truck away from its door', { skip: !process.env.AHEAD_CORE }, async () => {
  const { CORE } = await import(`${process.env.AHEAD_CORE}/adapter.js`), S = await import(`${process.env.AHEAD_CORE}/state.js`);
  const st = CORE.start(266391041, null, { runTicks: 4920, slot: 6 }), words = plan({ CORE, S, keysFor, way: WAY_A, st, side: 1, ticks: 240 });
  assert.equal(words.length, 240); assert.equal(st.i32[S.O_TICK], 0, 'the state given is left as it was');
  const c = structuredClone(st); for (let t = 0; t < DRIVE_AT; t++) CORE.step(c, [0, 0, 0, 0, 0]); for (const w of words) CORE.step(c, w);
  assert.ok(c.i32[S.O_TRUCK + S.T_X] > st.i32[S.O_TRUCK + S.T_X]);
});
test('#7581 the player who loses by plan drives also with fewer frames than the usual minimum', async () => {
  const run = async () => ({ end: 'WRECKED' });
  assert.equal((await driveSecond({ ...at, fps: async () => 28, run })).drove, false);
  assert.equal((await driveSecond({ ...at, fps: async () => 28, minFps: 20, run })).drove, true);
});
