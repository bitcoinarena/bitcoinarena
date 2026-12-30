// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DRIVEN NEXT BLOCK RUN (kanban #7004): the keys, the buttons, and what makes a driven run red.
import test from 'node:test'; import assert from 'node:assert/strict';
import { panelButtons, keysFor, inputsOf, missingSamples, steerProblems, noWinWhy, saysOf, won, steerRun, stateIn } from './steer.mjs';
import { skillMustPay } from './money.mjs';

const all = [0, 300, 600, 900], seat = (seat, o = {}) => ({ seat, ticks: 1000, gas: 900, first: 0, last: 999, samples: all, ...o });
const five = (o) => ['a', 'b', 'c', 'd', 'e'].map((s) => seat(s, o));
const good = { steer: { end: 'DELIVERED', screenScore: 1709000, why: null }, got: { outcome: 'DELIVERED', score: '1709000' }, held: five(), says: 'You won: 90 sat payout and your 90 sat stake back' };

test('#7004 the keys: gas all the time, towards the edge on its own side, then in', () => {
  assert.deepEqual(keysFor({ x: -100, z: 30, heading: 90 }, 1), ['ArrowUp', 'ArrowLeft']);
  assert.deepEqual(keysFor({ x: -100, z: -30, heading: 90 }, -1), ['ArrowUp', 'ArrowRight']);
  assert.deepEqual(keysFor({ x: 0, z: 70, heading: 90 }, 1), ['ArrowUp']);
  assert.deepEqual(keysFor({ x: 70, z: 78, heading: 90 }, 1), ['ArrowUp', 'ArrowRight']);
  assert.deepEqual(keysFor({ x: 0, z: 78, heading: 350 }, 1), ['ArrowUp', 'ArrowRight'], 'the short way round');
});
test('#7004 both buttons lie inside the screen, AUTO left of ROLL OUT', () => {
  for (const [w, h] of [[390, 844], [1280, 720], [780, 1688]]) { const b = panelButtons(w, h); assert.ok(b.auto.x > 0 && b.auto.x < b.rollOut.x && b.rollOut.x < w && b.auto.y > h * 0.7 && b.auto.y < h, `${w}x${h}`); }
});
test('#7004 a won run that every seat holds is right', () => { assert.deepEqual(steerProblems(good), []); assert.equal(won(good), true); });
test('#7004 no throttle at a seat, another score, another outcome, a missing sample, too few seats: each is said', () => {
  assert.match(steerProblems({ ...good, held: [...five().slice(1), seat('x', { gas: 0 })] }).join(), /no throttle at x/);
  assert.match(steerProblems({ ...good, got: { outcome: 'DELIVERED', score: '5' } }).join(), /score on the screen is 1709000 and the seats signed 5/);
  assert.match(steerProblems({ ...good, got: { outcome: 'FAILED', score: '0' } }).join(), /ended DELIVERED and the seats signed FAILED/);
  assert.match(steerProblems({ ...good, held: five({ samples: [0, 300, 900] }) }).join(), /1 due price samples .*600/);
  assert.match(steerProblems({ ...good, held: five().slice(1) }).join(), /only 4 seats/);
  assert.match(steerProblems({ ...good, says: null }).join(), /told the player nothing/);
  assert.deepEqual(steerProblems({ ...good, steer: null }), ['the run was never driven']);
});
test('#7004 a lost run is no fault; a late joiner owes only the samples after his first tick', () => {
  assert.deepEqual(steerProblems({ ...good, steer: { end: 'WRECKED', screenScore: 0, why: null }, got: { outcome: 'FAILED', score: '0' }, says: 'You lost this round: no payout' }), []);
  assert.deepEqual(missingSamples({ first: 717, last: 1300, samples: [900, 1200] }), []);
  assert.deepEqual(missingSamples({ first: 0, last: 650, samples: [300] }), [0, 600]);
});
test('#7004 what a seat holds is counted from its batches', () => {
  const o = inputsOf({ batches: [{ firstTick: 0, ticks: [[0, 0, 0, 0, 0], [65536, 0, 0, 0, 0]], samples: [[0, 5]] }, { firstTick: 2, ticks: [[65536, 1, 0, 0, 0]] }] });
  assert.deepEqual(o, { ticks: 3, gas: 2, first: 0, last: 2, samples: [0] });
});
test('#7004 fourteen driven runs without a win are red, thirteen are not', () => {
  const lost = (n) => Array.from({ length: n }, () => ({ won: false }));
  assert.equal(noWinWhy([{ won: true }, ...lost(13)]), null); assert.match(noWinWhy([{ won: true }, ...lost(14)]), /14 driven runs/);
});
test('#7004 the lobby\'s words', () => { assert.equal(saysOf('Balance 5 sat\nYou won: 90 sat payout and your 90 sat stake back\nDocs'), 'You won: 90 sat payout and your 90 sat stake back'); assert.equal(saysOf('Play now'), null); });
test('#7004 a walk-away\'s stake is taken when nobody won, and the player who lost gets his own back', () => {
  const settlement = { stakesMsat: [90000], paidMsat: [] };
  assert.deepEqual(skillMustPay({ outcome: 'FAILED', netMsat: 90000, settlement, walkAway: true }), { okMsat: [90000] });
  assert.ok(skillMustPay({ outcome: 'FAILED', netMsat: 90000, settlement }).bad);
  assert.ok(skillMustPay({ outcome: 'DELIVERED', netMsat: 90000, settlement, walkAway: true }).bad, 'a winner who is not paid stays red');
});
test('#7004 the hands: AUTO, ROLL OUT, the keys held down until the core ends the run, none held after it', async () => {
  const w = { x: -100, z: 30, heading: 90, hp: 100, cargo: 0, score: 0, state: 0, tick: 1, w: 390, h: 844 }, down = new Set(), did = []; let rolled = false;
  const near = (a, b) => Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2, at = panelButtons(390, 844);
  const pg = { mouse: { click: async (x, y) => { if (near({ x, y }, at.auto)) { did.push('auto'); w.cargo = 40000; } else if (near({ x, y }, at.rollOut) && w.cargo) { did.push('rollOut'); rolled = true; } } },
    keyboard: { down: async (k) => { down.add(k); }, up: async (k) => { down.delete(k); } } };
  const f = { locator: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 390, height: 844 }), focus: async () => {} }), evaluate: async () => { w.tick += 6; if (rolled && down.has('ArrowUp')) w.x += 20; if (w.x > 168) { w.state = 1; w.score = 500000; } return { ...w }; } };
  const r = await steerRun({ pg, f, log: () => {}, limitMs: 5000, everyMs: 5 });
  assert.deepEqual(did, ['auto', 'rollOut']); assert.equal(r.end, 'DELIVERED'); assert.equal(r.screenScore, 500000); assert.equal(r.why, null); assert.equal(down.size, 0);
});
test('#7019 the end words of the newer page are read: a loss, a stake that is back', async () => {
  const { overAt } = await import('./money.mjs');
  for (const t of ['You lost. 33 of your 100 sat come back.', 'Your stake is back.', 'Your order is settled: 33 sat of its 100 sat came back', 'You won: 165 sat payout']) assert.ok(overAt(t) >= 0 && (/order is settled/.test(t) || saysOf(t)), t);
  assert.equal(overAt('Waiting for the other player'), -1);
});
test('#7004 the core is read at Module.arenaCore, where the builds of v15 and v16 keep it', () => {
  const i32 = new Int32Array(32); i32[5] = -100 * 65536; i32[21] = 7;
  const had = { window: globalThis.window, document: globalThis.document };
  globalThis.document = { getElementById: () => ({ width: 390, height: 844 }) };
  try {
    globalThis.window = { unityInstance: { Module: { arenaCore: { st: { i32 } }, arenaNet: { client: { nextTick: 12 } } } } };
    const s = stateIn(); assert.equal(s.x, -100); assert.equal(s.cargo, 7); assert.equal(s.tick, 12);
    globalThis.window = { unityInstance: { Module: { arenaNet: { client: { nextTick: 12 } } } } };
    assert.deepEqual(stateIn(), { noCore: true, tick: 12, names: 'arenaNet' });
  } finally { Object.assign(globalThis, had); }
});
const hands = { mouse: { click: async () => {} }, keyboard: { down: async () => {}, up: async () => {} } };
const canvas = () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 390, height: 844 }), focus: async () => {} });
test('#7004 a truck that stands after ROLL OUT is KIT RED with what was read, not a missed round', async () => {
  const w = { x: -100, z: 30, heading: 90, hp: 100, cargo: 40000, score: 0, state: 0, tick: 1, w: 390, h: 844 };
  const r = await steerRun({ pg: hands, f: { locator: canvas, evaluate: async () => { w.tick += 6; return { ...w }; } }, log: () => {}, limitMs: 3000, everyMs: 5, stillMs: 60 });
  assert.match(r.why, /^KIT RED: the truck has not moved 0 s after ROLL OUT: x -100\.0 z 30\.0 .* state 0 tick \d+/); assert.equal(r.end, null); assert.equal(r.moved, false);
});
test('#7004 a run whose core cannot be read is KIT RED, and one that ends with the truck never moved too', async () => {
  const none = await steerRun({ pg: hands, f: { locator: canvas, evaluate: async () => ({ noCore: true, tick: 50, names: 'arenaNet' }) }, log: () => {}, limitMs: 3000, everyMs: 5, stillMs: 60 });
  assert.match(none.why, /^KIT RED: .*ROLL OUT never clicked: no core state at tick 50, Module names: arenaNet$/);
  const missed = await steerRun({ pg: hands, f: { locator: canvas, evaluate: async () => ({ x: -100, z: 30, heading: 90, hp: 100, cargo: 0, score: 0, state: 3, tick: 4920, w: 390, h: 844 }) }, log: () => {}, limitMs: 3000, everyMs: 5 });
  assert.equal(missed.end, 'MISSED'); assert.match(missed.why, /^KIT RED: the truck never moved/);
});
