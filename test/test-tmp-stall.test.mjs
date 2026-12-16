// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5132: tools/test-tmp.mjs ends a run whose test file outlives its tests, as a red that names the file, and leaves a healthy run alone.
//     node --test test/test-tmp-stall.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

const STALL_MS = 2000;
function run(...files) {
  const start = Date.now();
  const r = spawnSync(process.execPath, ['tools/test-tmp.mjs', '--test', '--test-concurrency=2', ...files.map((f) => `test/fixtures/${f}`)], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, ARENA_TEST_APPS: '0', ARENA_TEST_STALL_MS: String(STALL_MS) },
  });
  return { ...r, ms: Date.now() - start };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a file that outlives its test ends the run within the quiet time, nonzero, named, and the later file still reports', () => {
  const r = run('stall-leak.mjs', 'stall-after.mjs');
  assert.equal(r.status, 1, `status ${r.status} signal ${r.signal} after ${r.ms} ms\n${r.stderr}`);
  assert.ok(r.ms < STALL_MS + 8000, `${r.ms} ms`);
  assert.match(r.stderr, /NO TEST RESULT FOR 2 s/);
  assert.match(r.stderr, /stalled on test\/fixtures\/stall-leak\.mjs:/);
  assert.match(r.stdout, /✔ after: a later file still reports/);
  const seat = Number(r.stdout.match(/leaked child (\d+)/)[1]);
  if (existsSync('/proc')) assert.equal(alive(seat), false, `the leaked child ${seat} survived`);
});

test('a healthy run whose files take longer than the quiet time passes untouched', () => {
  const r = run('stall-healthy.mjs', 'stall-after.mjs');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✔ healthy 3/);
  assert.match(r.stdout, /✔ after: a later file still reports/);
  assert.doesNotMatch(r.stderr, /NO TEST RESULT|stalled/);
});
