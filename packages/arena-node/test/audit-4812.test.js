// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4812 (audit a20 wf20-d2-game-hosting-1, malicious game author): a way around the #4453 fix of #4215. The version-40 count saw only
// what the core's own syntax allocates; the built-ins it calls allocated unseen - Array(n) (a call, not `new`), fill/concat/map/slice,
// Array.from, String.prototype.padEnd/repeat. So a version-40 core reached the core thread's heap limit within one tick and V8's GC timing,
// not the input, decided whether the call died. Safe: what a built-in makes is charged on the per-tick count, so such a call is refused by
// the count's bound - the same on every seat - never by a heap death; and the built-ins still answer as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadCore } from '../src/core-sandbox.js';

const one = (src) => ({ files: new Map([['core.mjs', src]]), entry: 'core.mjs' });
const moves = () => [{ key: randomBytes(32).toString('hex'), move: 0 }, { key: randomBytes(32).toString('hex'), move: 1 }];
const decideOnce = (src, v40 = true) => {
  const box = loadCore(one(src), { v40 });
  try { return { ok: true, v: box.call('decide', { moves: moves(), config: {} }) }; } catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};
const verdicts = (body) => `export const DECIDE = { name: "t", decide(moves) { ${body}; const out = {}; for (const m of moves) out[m.key] = "DRAW"; return out; } };\n`;
const BOUND = /allocated more than|keeps more than|grew its strings/;

test('#4812 a version-40 decide that fills its heap through built-ins (Array(n).fill) is refused by the count, never by a heap death', () => {
  const r = decideOnce(verdicts('const keep = []; for (let i = 0; i < 400; i++) keep.push(Array(65536).fill(i + 0.5))'));
  console.log('  FACTS 4812 fill:', r.ok ? 'ok' : r.why);
  assert.equal(r.ok, false);
  assert.match(r.why, BOUND);
});

test('#4812 near the heap limit through built-ins, the same version-40 decide has one outcome on every fresh thread, never a heap death', () => {
  const outcomes = {};
  for (const n of [232, 238, 242]) {
    const src = verdicts(`const keep = []; for (let i = 0; i < ${n}; i++) { keep.push(Array(65536).fill(i + 0.5)); if (keep.length > ${n - 40}) keep.shift(); } const t = []; for (let i = 0; i < 40; i++) t.push(Array(65536).fill(0.25))`);
    outcomes[n] = Array.from({ length: 4 }, () => { const r = decideOnce(src); return r.ok ? 'ok' : (/out of its heap/.test(r.why) ? 'heap death' : r.why.slice(0, 60)); });
  }
  console.log('  FACTS 4812 near-limit:', JSON.stringify(outcomes));
  for (const [n, o] of Object.entries(outcomes)) {
    assert.equal(new Set(o).size, 1, `n=${n}: ${JSON.stringify(o)}`);
    assert.ok(!o.includes('heap death'), `n=${n}: ${JSON.stringify(o)}`);
  }
});

test('#4812 the other ways a built-in makes a large array or string are charged too', () => {
  for (const body of [
    'const keep = []; for (let i = 0; i < 400; i++) keep.push([].constructor(65536))',
    'const keep = []; for (let i = 0; i < 400; i++) keep.push(new Array(65536))',
    'const keep = []; for (let i = 0; i < 400; i++) keep.push(Array.from({ length: 65536 }, () => 0.5))',
    'const a = [0.5, 1.5, 2.5, 3.5]; const keep = []; for (let i = 0; i < 400; i++) { const b = []; b.length = 65536; keep.push(b.fill(0.5)); }',
    'const a = []; a.length = 65536; const b = a.fill(0.5); const keep = []; for (let i = 0; i < 400; i++) keep.push(b.concat(b))',
    'const a = []; a.length = 65536; const b = a.fill(0.5); const keep = []; for (let i = 0; i < 400; i++) keep.push(b.map((x) => x))',
    // (flat runs in JS, core-nest.js: the count is first brought near its bound by objects, so the flat's own elements cross it)
    'for (let i = 0; i < 990000; i++) { const o = {}; } const a = []; a.length = 65536; const b = a.fill(0.5); const c = [b, b].flat()',
    'const keep = []; for (let i = 0; i < 400; i++) keep.push("x".repeat(1 << 20))',
    'const keep = []; for (let i = 0; i < 400; i++) keep.push("x".padEnd(1 << 20, "y"))',
  ]) {
    const r = decideOnce(verdicts(body));
    assert.equal(r.ok, false, body);
    assert.match(r.why, BOUND, body);
  }
});

test('#4812 the charged built-ins answer as the language says, and small uses pass', () => {
  const body = `const r = [Array(3).fill(7), new Array(2).fill(1, 1), Array.from([1, 2], (x) => x * 2), Array.from('ab'), Array.of(1, 2), [1].concat([2, 3], 4),
    [1, 2, 3].filter((x) => x > 1), [[1], [2, [3]]].flat(), [1, 2].flatMap((x) => [x, x]), [3, 1, 2].toSorted(), [1, 2].toReversed(), [1, 2].with(0, 9),
    [1, 2, 3].toSpliced(1, 1, 7, 8), [1, 2, 3].map((x) => x + 1), [1, 2, 3].slice(1), "ab".repeat(2), "7".padStart(3, "0"), "7".padEnd(2), ["a", 1, null].join("-"),
    [1, 2, 3, 4].fill(0, -2), Array.prototype.fill.call({ length: 2 }, 5), Array === [].constructor, [] instanceof Array, Array.isArray(Array(1))];
    throw new Error(JSON.stringify(r))`;
  const r = decideOnce(`export const DECIDE = { name: "t", decide() { ${body} } };\n`);
  assert.equal(r.ok, false);
  assert.deepEqual(JSON.parse(r.why.slice(r.why.indexOf('['))), [[7, 7, 7], [null, 1], [2, 4], ['a', 'b'], [1, 2], [1, 2, 3, 4], [2, 3], [1, 2, [3]], [1, 1, 2, 2], [1, 2, 3], [2, 1], [9, 2],
    [1, 7, 8, 3], [2, 3, 4], [2, 3], 'abab', '007', '7 ', 'a-1-', [1, 2, 0, 0], { 0: 5, 1: 5, length: 2 }, true, true, true]);
  assert.equal(decideOnce(verdicts('const keep = []; for (let i = 0; i < 20; i++) keep.push(Array(1000).fill(i))')).ok, true);
});

test('#4812 below version 40 nothing is charged (those cores load byte for byte as before)', () => {
  assert.equal(decideOnce(verdicts('const keep = []; for (let i = 0; i < 80; i++) keep.push(Array(65536).fill(i + 0.5))'), false).ok, true);
});
