// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs names a failure of a PR's CI run as new only when its file, run alone, fails it at the PR's head and
// passes it at the merge base; the base branch's CI history only settles a failure a completed base job also had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, check, failuresOf, failuresOfRun, planFor, runAlone } from '../../../tools/new-reds.mjs';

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

const job = (name, conclusion, ...tests) => ({ name, completed: conclusion !== 'cancelled', failed: conclusion === 'failure', tests: new Set(tests) });
const plan = (job, file) => ({ pkg: job === 'checks' ? 'arena-client' : 'arena-node', pre: job.startsWith('suite') ? ['build'] : [], argv: [file] });
/** check() with each file's result alone given per side: a list of the keys that fail, or null for a file that did not finish. */
const judge = (jobs, baseRuns, alone, opts = {}) => {
  const ran = [];
  const runFile = (side, p) => { ran.push(`${side} ${p.argv[0]}`); const r = alone[side][p.argv[0]]; return r === null ? null : new Set(r ?? []); };
  const out = check(failuresOfRun(jobs), baseHistory(baseRuns), { plan, runFile, prepare: (side) => ran.push(`${side} build`), ...opts });
  return { verdicts: Object.fromEntries(out.map((r) => [r.key, r.verdict])), ran };
};

const A = 'test/a.test.js > K-28', B = 'test/b.test.js > slow', C = 'test/c.test.js > hang';

test('alone at the head and at the base: fails at both is a base red, at the head only new, passes at the head flaky, no finish unknown', () => {
  const { verdicts, ran } = judge([job('node (3)', 'failure', A, B, C, 'test/d.test.js > d', 'test/e.test.js > e')], [], {
    head: { 'test/a.test.js': [A], 'test/b.test.js': [B], 'test/c.test.js': null, 'test/d.test.js': [], 'test/e.test.js': ['test/e.test.js > e'] },
    base: { 'test/a.test.js': [A], 'test/b.test.js': [], 'test/e.test.js': null },
  });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'new', [C]: 'unknown', 'test/d.test.js > d': 'flaky', 'test/e.test.js > e': 'unknown' });
  assert.ok(!ran.includes('base test/c.test.js') && !ran.includes('base test/d.test.js'), 'the base runs only a file that failed again at the head');
});

test('a completed base job that had the failure settles it with no rerun; a cancelled one gives no data', () => {
  const run = [job('node (3)', 'failure', A, B)];
  const alone = { head: { 'test/a.test.js': [A], 'test/b.test.js': [B] }, base: { 'test/a.test.js': [], 'test/b.test.js': [] } };
  const { verdicts, ran } = judge(run, [{ jobs: [job('node (3)', 'failure', A), job('node (5)', 'failure', B)] }], alone);
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'new' }, 'the same test in another job is no data');
  assert.deepEqual(ran, ['head test/b.test.js', 'base test/b.test.js']);
  assert.deepEqual(judge(run, [{ jobs: [job('node (3)', 'cancelled', A)] }], alone).verdicts, { [A]: 'new', [B]: 'new' });
  assert.deepEqual([...baseHistory([{ jobs: [job('checks', 'cancelled')] }, { jobs: [job('checks', 'success')] }])].map(([n, h]) => [n, h.runs]),
    [['checks', 1]], 'a cancelled job is not counted as a base run with data');
});

test('a failed job that names no test is new unless a completed base job of that name failed', () => {
  const run = [job('checks', 'failure'), job('suite (arena-web)', 'failure'), job('node (1)', 'success')];
  const { verdicts, ran } = judge(run, [{ jobs: [job('checks', 'failure', 'test/bundle-fresh.test.js > x'), job('suite (arena-web)', 'cancelled')] }], { head: {}, base: {} });
  assert.deepEqual(verdicts, { 'job checks': 'base', 'job suite (arena-web)': 'new' });
  assert.deepEqual(ran, []);
});

test('files with no build step run first, a build runs once per side and package, and past the deadline a failure is not checked', () => {
  const F = 'test/f.test.js > f', G = 'test/g.test.js > g', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', F, G), job('checks', 'failure', Z)];
  const alone = { head: { 'test/z.test.js': [Z], 'test/f.test.js': [F], 'test/g.test.js': [G] }, base: { 'test/z.test.js': [Z] } };
  assert.deepEqual(judge(run, [], alone).ran, ['head test/z.test.js', 'base test/z.test.js', 'head build', 'head test/f.test.js', 'base build',
    'base test/f.test.js', 'head test/g.test.js', 'base test/g.test.js']);
  let t = 0;
  const { verdicts } = judge(run, [], alone, { now: () => (t += 10), deadline: 25 });
  assert.deepEqual(verdicts, { [Z]: 'base', [F]: 'not checked', [G]: 'not checked' });
});

test('a file runs as its job runs it: arena-node\'s command for the shards, a suite\'s build first, checks in the package that holds it', () => {
  const node = planFor('node (3)', 'test/x.test.js');
  assert.equal(node.pkg, 'arena-node');
  assert.deepEqual(node.argv.slice(1), ['../../tools/test-tmp.mjs', '--experimental-test-module-mocks', '--test', '--test-timeout=120000', '--test-concurrency=1', 'test/x.test.js']);
  assert.deepEqual(planFor('suite (arena-client)', 'test/nip04-stranger.test.js').pre, ['node tools/bundle.js', 'node tools/bundle-curve.js']);
  assert.deepEqual(planFor('checks', 'test/bundle-fresh.test.js'), { ...planFor('suite (arena-client)', 'test/bundle-fresh.test.js'), pre: [] });
  assert.equal(planFor('checks', 'test/dist-fresh.test.mjs').pkg, 'arena-web');
  assert.equal(planFor('checks', 'test/no-such.test.js'), null);
});

test('a file run alone gives its failing tests; one that does not finish gives null; one the tree lacks fails nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-'));
  try {
    mkdirSync(join(dir, 'packages', 'p', 'test'), { recursive: true });
    writeFileSync(join(dir, 'packages', 'p', 'test', 'a.test.js'), "import { test } from 'node:test';\ntest('ok', () => {});\ntest('red', () => { throw new Error('x'); });\n");
    writeFileSync(join(dir, 'packages', 'p', 'test', 'hang.test.js'), 'setInterval(() => {}, 1000);\n');
    const run = (file, timeout = 60_000) => runAlone(dir, { pkg: 'p', pre: [], argv: [process.execPath, '--test', file] }, timeout);
    assert.deepEqual([...run('test/a.test.js')], ['test/a.test.js > red']);
    assert.equal(run('test/hang.test.js', 2000), null);
    assert.deepEqual([...run('test/gone.test.js')], []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
