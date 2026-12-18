// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs names the failures of a PR's CI run that no base run has, and runs each arena-node one again alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failuresOf, newReds, rerun } from '../../../tools/new-reds.mjs';

const T = '2026-12-17T21:49:07.0634211Z ';
const log = (...fails) => [
  `${T}✔ a test that passed (12.5ms)`,
  `${T}✖ an inline failure the list repeats (3.1ms)`,
  `${T}ℹ fail ${fails.length}`,
  `${T}\x1b[31m✖ failing tests:\x1b[39m`,
  '',
  ...fails.flatMap(([file, name]) => [`${T}test at ${file}:19:1`, `${T}\x1b[31m✖ ${name} (1924.79716ms)\x1b[39m`, `${T}  AssertionError [ERR_ASSERTION]: x`]),
].join('\n');

test('a log names the failing tests of its "failing tests:" list, each with its file, colours and times taken off', () => {
  assert.deepEqual([...failuresOf(log(['test/a.test.js', 'K-28 no quadratic regex'], ['test/b.test.js', 'rock beats scissors (two players)']))],
    ['test/a.test.js > K-28 no quadratic regex', 'test/b.test.js > rock beats scissors (two players)']);
  assert.equal(failuresOf(log()).size, 0);
  assert.equal(failuresOf('✖ a failure with no list (2ms)').size, 0);
});

const job = (name, failed, ...tests) => ({ name, failed, tests: new Set(tests) });

test('a failure is new only when no base run has it; a failed job with no test named is compared by its name', () => {
  const run = { jobs: [job('node (3)', true, 'test/a.test.js > K-28', 'test/c.test.js > flaky'), job('checks', true), job('suite (arena-web)', true), job('node (1)', false)] };
  const bases = [{ jobs: [job('node (5)', true, 'test/c.test.js > flaky'), job('checks', false)] }, { jobs: [job('suite (arena-web)', true)] }];
  assert.deepEqual(newReds(run, bases), [{ key: 'job checks', job: 'checks' }, { key: 'test/a.test.js > K-28', job: 'node (3)' }]);
  assert.deepEqual(newReds(run, [run]), []);
});

test('each arena-node file is run again once; a red that fails again stays red, one that passes is flaky, another package is not run', () => {
  const ran = [];
  const runFile = (file) => { ran.push(file); return file === 'test/a.test.js' ? log([file, 'K-28']) : log(); };
  const reds = [{ key: 'test/a.test.js > K-28', job: 'node (3)' }, { key: 'test/a.test.js > other', job: 'node (3)' },
    { key: 'test/b.test.js > slow', job: 'perf' }, { key: 'test/w.test.mjs > site copies', job: 'suite (arena-web)' }, { key: 'job checks', job: 'checks' }];
  assert.deepEqual(rerun(reds, runFile).map((r) => r.again), [true, false, false, null, null]);
  assert.deepEqual(ran, ['test/a.test.js', 'test/b.test.js']);
  assert.deepEqual(rerun(reds.slice(0, 1), () => 'Error: Cannot find module').map((r) => r.again), [null], 'a file that did not run is not flaky');
});
