// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4592 (wf20 d0-game-hosting-2, gap in #4483 / #4453): the version-40 state walk counted a function as 16 bytes and walked objects
// by Reflect.ownKeys, so state a core kept in a closure, a function's own property, a bound function's arguments, a private class field (#x)
// or as a WeakMap value was never measured - a hostile game author kept growing state across ticks past CORE_STATE_BYTES.
// SAFE BEHAVIOUR: state kept past 8 MiB fails at the next mark wherever the core keeps it (or the core cannot keep it there at all), and an
// honest core of closures, classes and object methods still answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from '../src/core-sandbox.js';

const one = (src) => ({ files: new Map([['core.mjs', src]]), entry: 'core.mjs' });
const replayMarks = (src, ticks, marks = []) => {
  let box;
  try {
    box = loadCore(one(src), { v40: true });
    return { ok: true, v: box.call('replay', { seedWord: 1, config: {}, runTicks: ticks, start: 0, words: Array.from({ length: ticks }, () => [0, 0, 0, 0, 0]), events: [], marks, pictures: [] }) };
  } catch (e) { return { ok: false, why: e.message }; } finally { try { if (box) box.end(); } catch { /* gone */ } }
};
const HIDE = {
  closure: { top: 'const keep = (() => { const a = []; return (x) => { a.push(x); }; })();', start: '{ n: 0 }', push: 'keep(new Uint8Array(1 << 20));' },
  method: { top: 'const keep = (() => { const a = []; return { put(x) { a.push(x); } }; })();', start: '{ n: 0 }', push: 'keep.put(new Uint8Array(1 << 20));' },
  declared: { top: 'const keep = (() => { const a = []; function put(x) { a.push(x); } return put; })();', start: '{ n: 0 }', push: 'keep(new Uint8Array(1 << 20));' },
  classMethod: { top: 'const K = (() => { const a = []; return class { static put(x) { a.push(x); } }; })();', start: '{ n: 0 }', push: 'K.put(new Uint8Array(1 << 20));' },
  inState: { top: 'const mk = () => { const a = []; return (x) => { a.push(x); }; };', start: '{ n: 0, f: mk() }', push: 'st.f(new Uint8Array(1 << 20));' },
  blockVar: { top: 'if (true) { var a = []; } function put(x) { a.push(x); }', start: '{ n: 0 }', push: 'put(new Uint8Array(1 << 20));' },
  fnProp: { top: 'function put(x) { put.list.push(x); } put.list = [];', start: '{ n: 0 }', push: 'put(new Uint8Array(1 << 20));' },
  bound: { top: 'const keep = ((a) => a.push.bind(a))([]);', start: '{ n: 0 }', push: 'keep(new Uint8Array(1 << 20));' },
  privateField: { top: 'class Box { #a = []; put(x) { this.#a.push(x); } }', start: '{ n: 0, box: new Box() }', push: 'st.box.put(new Uint8Array(1 << 20));' },
  weakMap: { top: 'const side = new WeakMap();', start: '{ n: 0 }', push: 'if (!side.has(st)) side.set(st, []); side.get(st).push(new Uint8Array(1 << 20));' },
};
const coreOf = (h) => `${h.top}
export const CORE = { name: "t", start() { return ${h.start}; }, eventsOf() { return { before() {}, count: 0 }; },
  step(st) { st.n++; ${h.push} }, stateHash(st) { return "h" + st.n; }, result(st) { return { outcome: null, score: st.n }; } };\n`;

test('#4592 state kept past 8 MiB in a closure, method, class, function property, bound function, private field or WeakMap is refused', () => {
  const facts = {};
  for (const [where, h] of Object.entries(HIDE)) {
    const r = replayMarks(coreOf(h), 12, [[4, 'h4'], [12, 'h12']]);
    facts[where] = r.ok ? `ok score ${r.v.score}` : r.why;
  }
  console.log('  FACTS 4592 12 MiB kept:', JSON.stringify(facts));
  for (const where of Object.keys(HIDE)) {
    assert.match(facts[where], /keeps more than 8388608 bytes of state|private|WeakMap is not defined/, `${where}: 12 MiB kept, unmeasured`);
  }
  // under the bound the same hiding places answer (the walk refuses only what is too much; a marked replay runs twice on one thread since
  // #4692, so 3 ticks keep 6 MiB in a module-scope closure)
  for (const where of ['closure', 'method', 'declared', 'classMethod', 'inState', 'blockVar', 'fnProp', 'bound']) {
    const r = replayMarks(coreOf(HIDE[where]), 3, [[3, 'h3']]);
    assert.equal(r.ok, true, `${where}: 6 MiB kept: ${r.why}`);
  }
});

test('#4592 an honest core of closures, classes, getters and nested functions still answers alike', () => {
  const src = `class Acc { constructor() { this.v = 0; } add(k) { this.v += k; return this; } static of() { return new Acc(); } get twice() { return this.v * 2; } }
const mk = (base) => { let n = base; const o = { inc() { n++; return n; }, get now() { return n; } }; function peek() { return o.now; } return { o, peek }; };
export const CORE = { name: "t", start() { return { n: 0, acc: Acc.of(), c: mk(5) }; }, eventsOf() { return { before() {}, count: 0 }; },
  step(st) { st.n++; st.acc.add([1, 2, 3].map((x) => x * st.n).reduce((a, b) => a + b, 0)); st.c.o.inc(); switch (st.n % 2) { case 0: st.n += 0; break; default: break; } },
  stateHash(st) { return "h" + st.n + ":" + st.acc.twice + ":" + st.c.peek(); }, result(st) { return { outcome: null, score: st.n }; } };\n`;
  const a = replayMarks(src, 20, [[10, 'h10:660:15']]), b = replayMarks(src, 20, [[10, 'h10:660:15']]);
  assert.equal(a.ok, true, a.why); assert.deepEqual(a, b);
  assert.equal(a.v.score, 20);
});
