// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7809, #6788: a core's source is read and prepared in the compile child, never on the thread that loads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import { prepareApart } from '../src/core-compile-apart.js';
import { instrumentCore, coreBudget, CORE_FUNCTIONS_MAX, CORE_SOURCE_MAX } from '../src/core-depth.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { trialRun, TRIAL_MS } from '../src/plugin-trial.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';

const DECIDE = "export const DECIDE = { name: 'g', decide(moves) { const o = {}; for (const m of moves) o[m.key] = 'DRAW'; return o; } };\n";
const apart = (files, over = {}) => prepareApart(new Map(Object.entries(files)), { heap: { maxOldGenerationSizeMb: 128 }, ms: 30000, budget: coreBudget(), v40: true, ...over });
const declarations = (n) => DECIDE + Array.from({ length: n }, (_, i) => `let v${i}=${i};`).join('');
const nestedNames = (names, deep) => `${DECIDE}export const N=${'()=>'.repeat(deep)}[${Array.from({ length: names }, (_, i) => `n${i}`).join(',')}];`;
const spawns = (stand, body) => {
  const real = cp.spawnSync;
  let n = 0;
  cp.spawnSync = (...a) => { n++; return stand ? stand(...a) : real(...a); };
  syncBuiltinESMExports();
  try { body(); } finally { cp.spawnSync = real; syncBuiltinESMExports(); }
  return n;
};

for (const [name, src] of [['48,000 declarations (#7809)', declarations(48000)], ['115,000 names under 400 arrows (#6788)', nestedNames(115000, 400)]]) {
  test(`a source slow to read holds the caller no longer than the trial's limit: ${name}`, () => {
    const t0 = performance.now();
    const r = trialRun(src, { resultType: RESULT_TYPE.HEAD_TO_HEAD, players: 2, moveCount: 3, requiredProtocolVersion: 40 }, { name: 'g' });
    const held = performance.now() - t0;
    assert.ok(held < TRIAL_MS + 1000, `held ${Math.round(held)} ms`);
    assert.ok(r.ok || r.outOfTime, r.why);
  });
}

test('the text that comes back is instrumentCore\'s own, for every file, under both rules', () => {
  const files = { 'core.mjs': `import { d } from './lib/d.js';\n${DECIDE}export class C { a = 1; b(x = d) { return () => this.a + x; } }`,
    'lib/d.js': "export const d = '\u2028COMPILED\u2028 \\n \" é 語 🎲';\nexport function f() { try { f(); } catch (e) { return e; } }\n" };
  for (const v40 of [true, false]) {
    const budget = coreBudget(), r = apart(files, { v40 });
    assert.equal(r.ok, true, r.why);
    assert.deepEqual([...r.files], Object.entries(files).map(([rel, text]) => [rel, instrumentCore(text, rel, budget, { v40 })]));
  }
});

test('a refusal of the source keeps its words, and one budget holds for all files', () => {
  const half = `export const F=[${'()=>0,'.repeat(CORE_FUNCTIONS_MAX / 2 + 1)}];`;
  for (const files of [{ 'a.js': 'export const = 1;' }, { 'a.js': "import 'arena:depth';" }, { 'a.js': half, 'b.js': half }]) {
    const budget = coreBudget();
    let why;
    try { for (const [rel, text] of Object.entries(files)) instrumentCore(text, rel, budget, { v40: true }); } catch (e) { why = e.message; }
    assert.ok(why, 'instrumentCore refuses it');
    assert.deepEqual(apart(files), { ok: false, why });
  }
});

test('a source that runs the child out of heap while it is read is refused for good, not asked again', () => {
  const files = { 'core.mjs': `${DECIDE}export const F=[${'{a:1},'.repeat(41000)}];` }, small = { heap: { maxOldGenerationSizeMb: 16 } };
  const r = apart(files, small);
  assert.match(r.why, /runs out of heap/);
  assert.notEqual(r.outOfTime, true);
  assert.equal(spawns(null, () => assert.deepEqual(apart(files, small), r)), 0);
});

test('a source over the size limit is refused before anything is made of it', () => {
  const files = { 'a.js': `/*${'\x01'.repeat(CORE_SOURCE_MAX - 100)}*/`, 'b.js': `/*${'\x01'.repeat(200)}*/` };
  assert.equal(spawns(null, () => assert.match(apart(files).why, /^the core is too large: /)), 0);
});

test('a refusal that quotes the source is short, and its words do not make it one to ask again', () => {
  assert.ok(apart({ 'a.js': `const __arena$${'a'.repeat(1e6)}=1;` }).why.length <= 4096);
  const words = 'did not compile within 1 ms in a process of its own', src = `const a=1;export{a as "${words}",a as "${words}"};`;
  const file = join(mkdtempSync(join(tmpdir(), 'read-apart-')), 'core.mjs');
  writeFileSync(file, src);
  const core = { name: 'quotes', hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href };
  const ask = () => { try { sandboxFor(core); } catch (e) { return e.message; } return 'loaded'; };
  assert.match(ask(), new RegExp(words));
  writeFileSync(file, 'other bytes');
  assert.match(ask(), new RegExp(words), 'the refusal is kept: the second ask does not read the file');
});

test('a child ended by the machine under bubblewrap, or without a whole answer, says nothing about the core', () => {
  const files = { 'core.mjs': `${DECIDE}// ended\n` };
  for (const end of [{ status: 137 }, { status: 1, stderr: 'bwrap: Resource temporarily unavailable' }, { status: 0 }, { status: 0, stdout: '{"prepared":[' }, { status: 0, stdout: '{"prepared":[]}\nCOMPILED\n' }])
    spawns(() => ({ signal: null, stdout: '', stderr: '', ...end }), () => {
      const r = apart(files);
      assert.deepEqual([r.ok, r.outOfTime], [false, true], JSON.stringify(end));
      assert.match(r.why, /compile was stopped by the machine \(\w+\) in a process of its own/);
    });
  assert.equal(apart(files).ok, true);
});

test('a child that cannot start is the machine\'s fault: not finished, not kept, and the source is not read here', () => {
  const files = { 'core.mjs': `${DECIDE}// not started\n` };
  spawns(() => ({ status: null, signal: null, stdout: null, stderr: null, error: Object.assign(new Error('spawnSync'), { code: 'EAGAIN' }) }), () => {
    const r = apart(files);
    assert.deepEqual([r.ok, r.outOfTime, r.files], [false, true, undefined]);
    assert.match(r.why, /compile was stopped by the machine \(EAGAIN\) in a process of its own/);
  });
  assert.equal(apart(files).ok, true);
  assert.equal(spawns(null, () => assert.equal(apart(files).ok, true)), 0, 'the second load of one source starts no process');
});

test('the prepared texts a thread keeps take at most 16 MiB of its heap, the last asked kept', { timeout: 120000 }, () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const heapMb = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1048576; };
  // one character past U+00FF: each of these takes just under 4 MiB, so four fit
  const wide = (i) => ({ 'core.mjs': `export const S='\u8a9e${i}${'a'.repeat(CORE_SOURCE_MAX - 1000)}';` });
  const before = heapMb();
  for (let i = 0; i < 6; i++) { const r = apart(wide(i)); assert.equal(r.ok, true, r.why); }
  const grown = heapMb() - before;
  assert.ok(grown > 12 && grown < 18, `the heap grew by ${grown.toFixed(1)} MB`);
  assert.equal(spawns(null, () => { for (const i of [2, 3, 4, 5]) apart(wide(i)); }), 0, 'the last four are kept');
  assert.equal(spawns(null, () => { for (const i of [0, 1]) apart(wide(i)); }), 2, 'the first two are prepared again');
});
