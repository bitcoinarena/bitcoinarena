// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4215 (#1489 q91-game-hosting-2, ruling #4445 item 1): near the core thread's heap limit a death is not set by the input (V8's GC
// timing decides), so a heap death is "no answer": a load-time one is not kept as the core's refusal (the next ask loads it again), and a
// decide that died gives the close no verdict at all - nothing to sign, never VOID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { sandboxFor, loadCore } from '../src/core-sandbox.js';
import { decideBoundedAsync, headToHeadResultsAsync } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'heap-4215-'));
const coreOf = (name, src) => { const file = join(dir, `${name}.mjs`); writeFileSync(file, src); return { name, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href }; };

test('#4215 a heap death while the core loads is not kept as its refusal: the next ask loads it again', () => {
  const core = coreOf('dies-at-load', 'let o = null;\nfor (;;) o = { n: o, a: 1, b: 2, c: 3 };\nexport const DECIDE = { name: "x", decide() { return {}; } };\n');
  const ask = () => { const t0 = Date.now(); try { sandboxFor(core); return { ok: true }; } catch (e) { return { ok: false, why: e.message, ms: Date.now() - t0 }; } };
  const a = ask(), b = ask();
  console.log('  FACTS 4215 load:', JSON.stringify({ a, b }));
  assert.equal(a.ok, false); assert.match(a.why, /out of its heap/);
  assert.equal(b.ok, false); assert.match(b.why, /out of its heap/);
  assert.ok(b.ms >= 20, `the second ask loaded the core again (${b.ms} ms), it did not answer a kept refusal`);
});

test('#4215 a decide that dies of its heap gives the close no verdict (nothing signed, not VOID), and is not run past DECIDE_TRIES', async () => {
  const box = loadCore({ files: new Map([['core.mjs', 'export const DECIDE = { name: "grow", decide(moves) { let o = null; for (;;) o = { n: o, a: 1, b: 2 }; } };\n']]), entry: 'core.mjs' }, { askMs: 60000 });   // the death is what is asked here: a slow machine fills the heap past the 2 s an ask has, and the time limit answers first (kanban #7750)
  const moves = [{ key: 'aa'.repeat(32), move: 0 }, { key: 'bb'.repeat(32), move: 1 }];
  const failed = new Map();
  let runs = 0;
  const close = () => decideBoundedAsync(failed, 'r:list', () => { runs++; return headToHeadResultsAsync(moves, (m, config) => box.callAsync('decide', { moves: m, config }), {}, { players: 2 }); });
  for (let i = 0; i < 3; i++) await assert.rejects(close(), /out of its heap/, 'no verdict, and no VOID results to sign');
  assert.equal(runs, 2);
  try { box.end(); } catch { /* gone */ }
});
