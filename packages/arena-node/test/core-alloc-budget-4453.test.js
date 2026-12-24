// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4453 (ruling #4445 items 2-3, ruling #4446 (b); #1489 q91-game-hosting-1 and -2): in the cores of manifests requiring protocol 40
// every allocation the instrumented core can see is counted per call - object and array literals, `new`, closures - and its string growth in
// bytes; a sticky RangeError at CORE_CALL_ALLOCS / CORE_CALL_STRING_BYTES fails the call alike on every fresh thread. And no engine error text
// reaches such a core: a native error it catches (catch binding or promise rejection) is a fresh error of the same constructor with a fixed
// message and no stack. The plugin trial runs both, so a version-40 game that does not fit is never hosted. Below 40 nothing changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadCore } from '../src/core-sandbox.js';
import { trialRun } from '../src/plugin-trial.js';
import { CORE_CALL_ALLOCS, CORE_CALL_STRING_BYTES, ENGINE_ERROR_SAID } from '../src/core-depth.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';

const one = (src) => ({ files: new Map([['core.mjs', src]]), entry: 'core.mjs' });
const moves = () => [{ key: randomBytes(32).toString('hex'), move: 0 }, { key: randomBytes(32).toString('hex'), move: 1 }];
const decideOnce = (src, v40) => {
  const box = loadCore(one(src), { v40 });
  try { return { ok: true, v: box.call('decide', { moves: moves(), config: {} }) }; } catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};
const verdicts = (body) => `export const DECIDE = { name: "t", decide(moves) { ${body}; const out = {}; for (const m of moves) out[m.key] = "DRAW"; return out; } };\n`;

test('#4453 the bounds are the ruled ones', () => {
  assert.equal(CORE_CALL_ALLOCS, 1000000);
  assert.equal(CORE_CALL_STRING_BYTES, 32 * 1024 * 1024);
});

test('#4453 q91-game-hosting-2: the near-limit adapter (1.56 M small objects kept) fails at the allocation bound alike on every fresh thread', () => {
  const src = verdicts('const keep = []; for (let i = 0; i < 1560000; i++) keep.push({ i, a: 1 })');
  const runs = Array.from({ length: 3 }, () => decideOnce(src, true));
  console.log('  FACTS 4453 near-limit:', JSON.stringify(runs.map((r) => r.ok ? 'ok' : r.why)));
  for (const r of runs) { assert.equal(r.ok, false); assert.match(r.why, /allocated more than 1000000/); }
  assert.equal(new Set(runs.map((r) => r.why)).size, 1, 'the same failure on every thread');
});

test('#4453 the bound is exact and per call: under it answers, over it fails, and catching the RangeError changes nothing', () => {
  // the counted allocations of one decide besides the loop: `out` (1)
  assert.equal(decideOnce(verdicts(`for (let i = 0; i < ${CORE_CALL_ALLOCS - 10}; i++) { const o = {}; }`), true).ok, true);
  const over = decideOnce(verdicts(`for (let i = 0; i < ${CORE_CALL_ALLOCS + 10}; i++) { const o = []; }`), true);
  assert.equal(over.ok, false); assert.match(over.why, /allocated more than/);
  const caught = decideOnce(verdicts('try { for (;;) { const f = () => 1; } } catch (e) { }'), true);
  assert.equal(caught.ok, false, 'sticky: the call fails though the core caught it'); assert.match(caught.why, /allocated more than/);
  const news = decideOnce(verdicts('const k = []; for (;;) k.length = (new Map(), 0)'), true);
  assert.equal(news.ok, false); assert.match(news.why, /allocated more than/);
  // per call: two calls on one thread each just under the bound both answer
  const box = loadCore(one(verdicts(`for (let i = 0; i < ${CORE_CALL_ALLOCS - 10}; i++) { const o = {}; }`)), { v40: true, oneThread: true });
  try { for (let i = 0; i < 2; i++) assert.ok(box.call('decide', { moves: moves(), config: {} })); } finally { box.end(); }
  // below 40 nothing is counted
  assert.equal(decideOnce(verdicts(`for (let i = 0; i < ${CORE_CALL_ALLOCS + 10}; i++) { const o = []; }`), false).ok, true);
});

test('#4453 string growth is counted in bytes: a doubling string fails at the bound, a string built by appends does not', () => {
  const dbl = decideOnce(verdicts('let s = "x"; for (let i = 0; i < 40; i++) s = s + s'), true);
  assert.equal(dbl.ok, false); assert.match(dbl.why, /grew its strings by more than 33554432 bytes/);
  const tpl = decideOnce(verdicts('let s = "x"; for (let i = 0; i < 40; i++) s = `${s}${s}`'), true);
  assert.equal(tpl.ok, false); assert.match(tpl.why, /grew its strings/);
  const member = decideOnce(verdicts('const o = { s: "x" }; for (let i = 0; i < 40; i++) o.s += o.s'), true);
  assert.equal(member.ok, false); assert.match(member.why, /grew its strings/);
  assert.equal(decideOnce(verdicts('let s = ""; for (let i = 0; i < 200000; i++) s += "ab"; if (s.length !== 400000) throw new Error("bad")'), true).ok, true);
  assert.equal(decideOnce(verdicts('let s = "x"; for (let i = 0; i < 25; i++) s = s + s'), false).ok, true, 'below 40 nothing is counted');
});

test('#4453 the instrumented core still computes as written (names, getters, templates, +=, classes)', () => {
  const r = decideOnce(verdicts(`
    const f = () => 1; let g; g = function () {}; const o = { h: () => 2, get x() { return 3; }, ['k' + 1]: () => 4 };
    class A { m() { return 5; } } const B = class {}; const t = \`a\${1 + 1}b\${"c"}\`; let s = "p"; s += 1; const q = { s: "u" }; q.s += "v";
    function* gen() { yield 1; } const n = [...gen()].length; const arr = [1, 2]; arr[0] += 1;
    const got = [f.name, g.name, o.h.name, o.x, o.k1(), new A().m(), B.name, t, s, q.s, n, arr[0], (1 + 2) * 3, "z" + {}];
    const want = ["f", "g", "h", 3, 4, 5, "B", "a2bc", "p1", "uv", 1, 2, 9, "z[object Object]"];
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(JSON.stringify(got))`), true);
  assert.equal(r.ok, true, r.why);
});

test('#4453 q91-game-hosting-1 (b): a version-40 core never reads an engine error text - catch and rejections alike', async () => {
  const src = `
    const seen = [];
    try { 2n ** -1n; } catch (e) { seen.push([e.constructor === RangeError, e.message, e.stack === undefined]); }
    try { null.x; } catch (e) { seen.push([e instanceof TypeError, e.message]); }
    try { JSON.parse("{"); } catch ({ message }) { seen.push(message); }
    try { throw new Error("mine"); } catch (e) { seen.push(e.message); }
    class Own extends TypeError {} try { throw new Own("own"); } catch (e) { seen.push(e.message); }
    const f = () => undefined.y; try { f(); } catch (e) { seen.push(e.message); }
    Promise.resolve("{").then(JSON.parse).catch((e) => seen.push(["rej", e instanceof SyntaxError, e.message]));
    Promise.any([Promise.reject(1)]).catch((e) => seen.push(["any", e instanceof AggregateError, e.message, e.errors.length]));
    export const DECIDE = { name: "t", decide(moves) { const out = {}; for (const m of moves) out[m.key] = JSON.stringify(seen); return out; } };
  `;
  const box = loadCore(one(src), { v40: true });
  let v; try { v = box.call('decide', { moves: [{ key: 'a'.repeat(64), move: 0 }], config: {} }); } finally { box.end(); }
  const seen = JSON.parse(v['a'.repeat(64)]);
  console.log('  FACTS 4453 (b):', JSON.stringify(seen));
  const F = ENGINE_ERROR_SAID;
  assert.deepEqual(seen, [[true, F, true], [true, F], F, 'mine', 'own', F, ['rej', true, F], ['any', true, F, 1]]);
  // below 40 the engine's text, as before
  const old = loadCore(one(src), { v40: false });
  try { const w = JSON.parse(old.call('decide', { moves: [{ key: 'a'.repeat(64), move: 0 }], config: {} })['a'.repeat(64)]); assert.notEqual(w[0][1], F); } finally { old.end(); }
});

test('#4453 the plugin trial runs the bound: a version-40 adapter over it is refused, the same adapter below 40 passes', () => {
  const src = verdicts('for (let i = 0; i < 1100000; i++) { const o = { i }; }');
  const manifest = (v) => ({ resultType: RESULT_TYPE.HEAD_TO_HEAD, players: 2, moveCount: 2, requiredProtocolVersion: v });
  const at40 = trialRun(src, manifest(40), { ms: 30000 });
  assert.equal(at40.ok, false); assert.match(at40.why, /allocated more than/);
  const at39 = trialRun(src, manifest(39), { ms: 30000 });
  assert.equal(at39.ok, true, at39.why);
});

// RULED #4481 (comment 13722) 1: the counters reset at every tick the core runs - each step of a replay or a warm run, and each decide
const tickCore = (perStep) => `export const CORE = { name: "t", start() { return { n: 0 }; }, eventsOf() { return { before() {}, count: 0 }; },
  step(st) { for (let i = 0; i < ${perStep}; i++) { const o = {}; } st.n++; }, stateHash(st) { return "h" + st.n; }, result(st) { return { outcome: null, score: st.n }; } };\n`;
const replayOf = (src, ticks) => {
  const box = loadCore(one(src), { v40: true });
  try { return { ok: true, v: box.call('replay', { seedWord: 1, config: {}, runTicks: ticks, start: 0, words: Array.from({ length: ticks }, () => [0, 0, 0, 0, 0]), events: [], marks: [], pictures: [] }) }; }
  catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};

test('#4481 a replay is counted per tick: 20 ticks of 600,000 allocations each answer, one tick of 1.2 M fails alike at every seat', () => {
  const many = replayOf(tickCore(600000), 20);
  assert.equal(many.ok, true, many.why); assert.equal(many.v.score, 20);
  const runs = Array.from({ length: 3 }, () => replayOf(tickCore(1200000), 3));
  console.log('  FACTS 4481 one tick 1.2 M:', JSON.stringify(runs.map((r) => r.ok ? 'ok' : r.why)));
  for (const r of runs) { assert.equal(r.ok, false); assert.match(r.why, /allocated more than 1000000/); }
  assert.equal(new Set(runs.map((r) => r.why)).size, 1);
  // the warm run steps per tick too
  const box = loadCore(one(tickCore(600000)), { v40: true, oneThread: true });
  try { const id = box.call('open', { seedWord: 1, config: {}, runTicks: 10 }); box.call('stepTo', { id, events: [], from: 0, words: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]] }); } finally { box.end(); }
});

// RULED #4483 (comment 13735): the run start has its own bound (4 M / 64 MiB), and the state the core keeps - st and everything its module
// scope reaches - is measured by the sandbox's fixed walk at every mark and at the end: above CORE_STATE_BYTES (8 MiB) the call fails
const replayMarks = (src, ticks, marks = []) => {
  const box = loadCore(one(src), { v40: true });
  try { return { ok: true, v: box.call('replay', { seedWord: 1, config: {}, runTicks: ticks, start: 0, words: Array.from({ length: ticks }, () => [0, 0, 0, 0, 0]), events: [], marks, pictures: [] }) }; }
  catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};
const startCore = (n) => `export const CORE = { name: "t", start() { for (let i = 0; i < ${n}; i++) { const o = {}; } return { n: 0 }; }, eventsOf() { return { before() {}, count: 0 }; },
  step(st) { st.n++; }, stateHash(st) { return "h" + st.n; }, result(st) { return { outcome: null, score: st.n }; } };\n`;

test('#4483 the run start has its own bound: 3.9 M allocations in start answer, 4.1 M fail alike at every seat', async () => {
  const { CORE_START_ALLOCS, CORE_START_STRING_BYTES } = await import('../src/core-depth.js');
  assert.equal(CORE_START_ALLOCS, 4000000); assert.equal(CORE_START_STRING_BYTES, 64 * 1024 * 1024);
  const fits = replayMarks(startCore(3900000), 3);
  assert.equal(fits.ok, true, fits.why);
  const runs = Array.from({ length: 2 }, () => replayMarks(startCore(4100000), 3));
  for (const r of runs) { assert.equal(r.ok, false); assert.match(r.why, /allocated more than 4000000 .* in its run's start/); }
  assert.equal(runs[0].why, runs[1].why);
});

const keepCore = (where) => `${where === 'module' ? 'const kept = [];' : ''}
export const CORE = { name: "t", start() { return { n: 0, kept: [] }; }, eventsOf() { return { before() {}, count: 0 }; },
  step(st) { st.n++; ${where === 'module' ? 'kept' : 'st.kept'}.push(new Uint8Array(1 << 20)); }, stateHash(st) { return "h" + st.n; }, result(st) { return { outcome: null, score: st.n }; } };\n`;

test('#4483 state kept past 8 MiB fails at the next mark - in st or hidden in a module variable - and under it answers', async () => {
  const { CORE_STATE_BYTES } = await import('../src/core-depth.js');
  assert.equal(CORE_STATE_BYTES, 8 * 1024 * 1024);
  for (const where of ['st', 'module']) {
    // with marks a module's state is measured double today (the test below): the replay the close runs asks none
    const under = replayMarks(keepCore(where), 6, where === 'st' ? [[6, 'h6']] : []);
    assert.equal(under.ok, true, `${where}: 6 MiB kept (${under.why})`);
    const over = replayMarks(keepCore(where), 12, [[4, 'h4'], [12, 'h12']]);
    console.log(`  FACTS 4483 ${where} 12 MiB:`, over.ok ? 'ok' : over.why);
    assert.equal(over.ok, false, where); assert.match(over.why, /keeps more than 8388608 bytes of state/);
  }
});

test('#4483 a marked replay answers what the close answers: 6 MiB kept in a module variable', { todo: 'kanban #5138: since #4692 a marked replay runs the inputs twice on one module instance, so module state counts twice - a fresh instance per run is needed' }, () => {
  const marked = replayMarks(keepCore('module'), 6, [[6, 'h6']]);
  assert.equal(marked.ok, true, marked.why);
});
