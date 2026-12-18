// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs names a failure of a PR's CI run as new when its file, run alone, fails it at the PR's head and passes
// it, or fails it for another reason, at the merge base; only CI at the merge base itself settles a failure with no rerun.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, build, check, COUNTS_AS_NEW, failuresOf, failuresOfRun, planFor, runAlone, stepsWithoutTests } from '../../../tools/new-reds.mjs';

const T = '2026-12-17T21:49:07.0634211Z ';
const log = (...fails) => [
  `${T}✔ a test that passed (12.5ms)`,
  `${T}✖ an inline failure the list repeats (3.1ms)`,
  `${T}ℹ fail ${fails.length}`,
  `${T}\x1b[31m✖ failing tests:\x1b[39m`,
  '',
  ...fails.flatMap(([file, name, why = 'AssertionError [ERR_ASSERTION]: x']) => [`${T}test at ${file}:19:1`,
    `${T}\x1b[31m✖ ${name} (1924.79716ms)\x1b[39m`, `${T}  ${why}`, `${T}      at TestContext.<anonymous> (file:///w/${file}:20:3)`]),
].join('\n');

test('a log names the failing tests of its "failing tests:" list with their reasons, temp paths, hex and numbers made alike', () => {
  const found = failuresOf(log(['test/a.test.js', 'K-28 no quadratic regex', 'Error: took 1503 ms in /tmp/arena-test-1AvqPQ/x.js, id 9f86d081884c7d65'],
    ['test/b.test.js', 'rock beats scissors (two players)']));
  assert.deepEqual([...found], [['test/a.test.js > K-28 no quadratic regex', 'Error: took N ms in <tmp>, id <hex>'],
    ['test/b.test.js > rock beats scissors (two players)', 'AssertionError [ERR_ASSERTION]: x']]);
  assert.equal(failuresOf(log()).size, 0);
  assert.equal(failuresOf('✖ a failure with no list (2ms)').size, 0);
});

const MB = 'mergebase';
/** A job of a run: its failing steps by name; those that name no test (bareSteps) are all of them when it names no test, unless given. */
const job = (name, conclusion, failedSteps, ...tests) => ({ name, conclusion, completed: conclusion !== 'cancelled', failed: conclusion === 'failure',
  failedSteps, bareSteps: tests.length ? [] : failedSteps, tests: new Map(tests.map((t) => (Array.isArray(t) ? t : [t, 'x']))) });
const plan = (job, file) => ({ pkg: /checks|arena-client/.test(job) ? 'arena-client' : 'arena-node', pre: job.startsWith('suite') ? ['build'] : [], argv: [file] });
/** check() with each file's runs alone given per side: per file a list of results (one per run, the last repeating), each the failing
 * keys (or [key, reason] pairs), or null for a run that did not finish. */
const judge = (jobs, baseRuns, alone, opts = {}) => {
  const ran = [], count = {};
  const runFile = (side, p) => {
    ran.push(`${side} ${p.argv[0]}`);
    const n = count[`${side} ${p.argv[0]}`] = (count[`${side} ${p.argv[0]}`] ?? -1) + 1;
    const runs = alone[side][p.argv[0]] ?? [[]], r = runs[Math.min(n, runs.length - 1)];
    return r === null ? null : new Map(r.map((t) => (Array.isArray(t) ? t : [t, 'x'])));
  };
  const out = check(failuresOfRun(jobs), baseHistory(baseRuns, MB), { plan, runFile, prepare: (side) => { ran.push(`${side} build`); return null; }, ...opts });
  return { verdicts: Object.fromEntries(out.map((r) => [r.key, r.verdict])), ran, out };
};

const A = 'test/a.test.js > K-28', B = 'test/b.test.js > slow', C = 'test/c.test.js > hang';

test('alone at the head and at the base: fails at both is a base red, at the head only new, no finish unknown', () => {
  const { verdicts, ran } = judge([job('node (3)', 'failure', ['npm test'], A, B, C, 'test/e.test.js > e')], [], {
    head: { 'test/a.test.js': [[A]], 'test/b.test.js': [[B]], 'test/c.test.js': [null], 'test/e.test.js': [['test/e.test.js > e']] },
    base: { 'test/a.test.js': [[A]], 'test/b.test.js': [[]], 'test/e.test.js': [null] },
  });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'new', [C]: 'unknown', 'test/e.test.js > e': 'unknown' });
  assert.ok(!ran.includes('base test/c.test.js'), 'the base runs only a file that failed at the head');
  assert.deepEqual(['a', 'b'].map((x) => ran.filter((r) => r === `head test/${x}.test.js`).length), [1, 3], 'a base red runs once at the head, a new red three times');
});

test('CI run 50311939350: a test that fails some of its three runs alone at the head is flaky with its counts, never a new red', () => {
  const run = [job('node (7)', 'failure', ['npm test'], A, B)];
  const { verdicts, out } = judge(run, [], { head: { 'test/a.test.js': [[A], [], [A]], 'test/b.test.js': [[B]] }, base: { 'test/a.test.js': [[]], 'test/b.test.js': [[]] } });
  assert.deepEqual(verdicts, { [A]: 'flaky', [B]: 'new' });
  assert.equal(out.find((r) => r.key === A).how, 'failed 2 of 3 runs alone at the head');
  assert.equal(out.find((r) => r.key === B).how, 'failed 3 of 3 runs alone at the head, passed 3 of 3 at the base');
  assert.ok(!COUNTS_AS_NEW.has('flaky') && COUNTS_AS_NEW.has('new'));
});

test('finding 1: only CI at the merge base settles a failure; an older base run that had it, or a cancelled job, settles nothing', () => {
  const run = [job('node (3)', 'failure', ['npm test'], A)];
  const alone = { head: { 'test/a.test.js': [[A]] }, base: { 'test/a.test.js': [[]] } };
  const older = { sha: 'older', jobs: [job('node (3)', 'failure', ['npm test'], A)] }, green = { sha: MB, jobs: [job('node (3)', 'success', [])] };
  assert.deepEqual(judge(run, [older, green], alone).verdicts, { [A]: 'new' });
  assert.deepEqual(judge(run, [{ sha: MB, jobs: [job('node (3)', 'cancelled', [], A)] }], alone).verdicts, { [A]: 'new' });
  const { verdicts, ran } = judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', ['npm test'], A)] }], alone);
  assert.deepEqual([verdicts, ran], [{ [A]: 'base' }, []], 'the same failure at the merge base needs no rerun');
  assert.deepEqual(judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', ['npm test'], [A, 'another reason'])] }], alone).verdicts, { [A]: 'new' },
    'the same test failing at the merge base for another reason is no shortcut');
});

test('finding 2: a failing step that names no test is a base red only when that job at the merge base failed at a step of that name', () => {
  const run = [job('checks', 'failure', ['licence headers']), job('node (1)', 'success', [])];
  const L = 'checks > step "licence headers"';
  const at = (...jobs) => judge(run, [{ sha: MB, jobs }], { head: {}, base: {} });
  assert.deepEqual(at(job('checks', 'failure', ['money guard'])).verdicts, { [L]: 'new' }, 'another failing step is no excuse');
  assert.deepEqual(at(job('checks', 'cancelled', [])).verdicts, { [L]: 'new' });
  assert.deepEqual(judge(run, [{ sha: 'older', jobs: [job('checks', 'failure', ['licence headers'])] }], { head: {}, base: {} }).verdicts, { [L]: 'new' });
  const same = at(job('checks', 'failure', ['licence headers']));
  assert.deepEqual([same.verdicts, same.ran], [{ [L]: 'base' }, []]);
  const timedOut = [{ ...job('node (2)', 'failure', []), conclusion: 'timed_out' }];
  assert.deepEqual(judge(timedOut, [], { head: {}, base: {} }).verdicts, { 'job node (2)': 'new' }, 'a timeout with no failing step is compared by its conclusion');
  assert.deepEqual(judge(timedOut, [{ sha: MB, jobs: [{ ...job('node (2)', 'failure', []), conclusion: 'timed_out' }] }], { head: {}, base: {} }).verdicts, { 'job node (2)': 'base' });
  assert.deepEqual(judge(timedOut, [{ sha: MB, jobs: [job('node (2)', 'success', [])] }], { head: {}, base: {} }).verdicts, { 'job node (2)': 'new' });
});

test('lead r4: a job that names failing tests and fails another step too: that step is compared by name at the merge base', () => {
  const Z = 'test/bundle-fresh.test.js > z';
  const head = { ...job('checks', 'failure', ['licence headers', 'client bundle fresh'], Z), bareSteps: ['licence headers'] };
  const base = { ...job('checks', 'failure', ['client bundle fresh'], Z), bareSteps: [] };
  const { verdicts } = judge([head], [{ sha: MB, jobs: [base] }], { head: {}, base: {} });
  assert.deepEqual(verdicts, { 'checks > step "licence headers"': 'new', [Z]: 'base' });
  assert.deepEqual(judge([head], [{ sha: MB, jobs: [{ ...base, failedSteps: ['licence headers', 'client bundle fresh'] }] }], { head: {}, base: {} }).verdicts,
    { 'checks > step "licence headers"': 'base', [Z]: 'base' });
});

test('a job log splits at each failing step\'s exit line: the steps whose output names no failing test', () => {
  const at = (line) => `2026-12-18T12:47:01.9406762Z ${line}`;
  const checksLog = [at('##[group]Run python3 tools/license-headers.py --check'), at('packages/arena-node/test/drawn-read-timer-5112.test.js: no header'),
    at('##[error]Process completed with exit code 1.'), at('##[group]Run node --test --test-timeout=120000 test/bundle-fresh.test.js'),
    at('\x1b[31m✖ failing tests:\x1b[39m'), at('test at test/bundle-fresh.test.js:44:50'), at('✖ verify.html a page serves is the build (301.86984ms)'),
    at('  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:'), at('##[error]Process completed with exit code 1.')].join('\n');
  assert.deepEqual(stepsWithoutTests(checksLog, ['licence headers', 'client bundle fresh']), ['licence headers']);
  assert.deepEqual(stepsWithoutTests(checksLog, ['licence headers', 'client bundle fresh', 'page scripts fresh']),
    ['licence headers', 'client bundle fresh', 'page scripts fresh'], 'counts that disagree keep every failing step');
  assert.deepEqual(stepsWithoutTests('', []), []);
});

test('finding 3, lead r4: a test that passes its run alone at the head is not run again, is listed apart and does not fail the job', () => {
  const D = 'test/d.test.js > order', E = 'test/e.test.js > flaky';
  const { verdicts, ran } = judge([job('node (3)', 'failure', ['npm test'], D, E)], [], {
    head: { 'test/d.test.js': [[]], 'test/e.test.js': [[], [E]] }, base: { 'test/e.test.js': [[E]] } });
  assert.deepEqual(verdicts, { [D]: 'passes alone', [E]: 'passes alone' });
  assert.deepEqual(ran, ['head test/d.test.js', 'head test/e.test.js'], 'one run each, none at the base');
  assert.ok(!COUNTS_AS_NEW.has('passes alone') && COUNTS_AS_NEW.has('changed') && COUNTS_AS_NEW.has('unknown') && COUNTS_AS_NEW.has('not checked'));
});

test('replay of 50311939350: a test that fails every run at the head is a base red when a later base run fails it the same way', () => {
  const run = [job('node (7)', 'failure', ['npm test'], A, B)];
  const { verdicts, ran } = judge(run, [], { head: { 'test/a.test.js': [[A]], 'test/b.test.js': [[B]] }, base: { 'test/a.test.js': [[], [A]], 'test/b.test.js': [[]] } });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'new' });
  assert.deepEqual(['a', 'b'].map((x) => ['head', 'base'].map((side) => ran.filter((r) => r === `${side} test/${x}.test.js`).length)), [[3, 2], [3, 3]],
    'the base runs until it fails the test the same way, at most three times');
});

test('finding 4: failing at both with another reason is a changed failure; the same reason with other numbers is a base red', () => {
  const run = [job('node (3)', 'failure', ['npm test'], A, B)];
  const { verdicts, out } = judge(run, [], {
    head: { 'test/a.test.js': [[[A, 'AssertionError: expected N, got N']]], 'test/b.test.js': [[[B, "Error: Cannot find module 'ws'"]]] },
    base: { 'test/a.test.js': [[[A, 'AssertionError: expected N, got N']]], 'test/b.test.js': [[[B, 'AssertionError: x']]] } });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'changed' });
  assert.match(out.find((r) => r.key === B).how, /Cannot find module 'ws'.*AssertionError: x/);
  const [a1, a2] = ['first', 'second'].map((when, i) => failuresOf(log(['test/a.test.js', 'K-28', `Error: ${when === 'first' ? 3 : 7} of 4096 opened at /tmp/t-${i}abc/f`])));
  assert.equal(a1.get('test/a.test.js > K-28'), a2.get('test/a.test.js > K-28'));
});

test('finding 5: a build that fails or runs past its time is named, and the failures that need it count as unknown', () => {
  const F = 'test/f.test.js > f', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', ['npm test'], F), job('checks', 'failure', ['client bundle fresh'], Z)];
  const alone = { head: { 'test/f.test.js': [[F]], 'test/z.test.js': [[Z]] }, base: { 'test/f.test.js': [[F]], 'test/z.test.js': [[Z]] } };
  const prepare = (side) => (side === 'base' ? 'node tools/bundle.js: exit 1 SyntaxError' : null);
  const { verdicts, out } = judge(run, [], alone, { prepare });
  assert.deepEqual(verdicts, { [F]: 'unknown', [Z]: 'base' });
  assert.match(out.find((r) => r.key === F).how, /build at the base failed: node tools\/bundle.js: exit 1/);
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-build-'));
  try {
    mkdirSync(join(dir, 'packages', 'p'), { recursive: true });
    assert.equal(build(dir, { pkg: 'p', pre: ['true'] }, 5000), null);
    assert.match(build(dir, { pkg: 'p', pre: ['true', 'echo broke >&2; exit 3'] }, 5000), /exit 3 broke$/);
    const t0 = Date.now();
    assert.match(build(dir, { pkg: 'p', pre: ['sleep 30'] }, 500), /stopped \(SIGKILL\)/);
    assert.ok(Date.now() - t0 < 10_000);
  } finally { rmdirSync(join(dir, 'packages', 'p')); rmdirSync(join(dir, 'packages')); rmdirSync(dir); }
});

test('files with no build step run first, a build runs once per side and package, and past the deadline a failure is not checked', () => {
  const F = 'test/f.test.js > f', G = 'test/g.test.js > g', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', ['npm test'], F, G), job('checks', 'failure', ['client bundle fresh'], Z)];
  const alone = { head: { 'test/z.test.js': [[Z]], 'test/f.test.js': [[F]], 'test/g.test.js': [[G]] }, base: { 'test/z.test.js': [[Z]], 'test/f.test.js': [[F]], 'test/g.test.js': [[G]] } };
  assert.deepEqual(judge(run, [], alone).ran, ['head test/z.test.js', 'base test/z.test.js', 'head build', 'head test/f.test.js', 'base build',
    'base test/f.test.js', 'head test/g.test.js', 'base test/g.test.js']);
  let t = 0;
  const { verdicts } = judge(run, [], alone, { now: () => (t += 10), deadline: 25 });
  assert.deepEqual(verdicts, { [Z]: 'base', [F]: 'not checked', [G]: 'not checked' });
});

test('the job\'s cost: past 5 confirmed new reds the rest run once', () => {
  const keys = 'pqrstuv'.split('').map((x) => `test/${x}.test.js > ${x}`), file = (k) => k.split(' > ')[0];
  const { verdicts, ran, out } = judge([job('node (3)', 'failure', ['npm test'], ...keys)], [],
    { head: Object.fromEntries(keys.map((k) => [file(k), [[k]]])), base: {} });
  assert.deepEqual(Object.values(verdicts), keys.map(() => 'new'));
  assert.deepEqual(keys.map((k) => ran.filter((r) => r === `head ${file(k)}`).length), [3, 3, 3, 3, 3, 1, 1]);
  assert.match(out.find((r) => r.key === keys[6]).how, /failed 1 of 1 runs alone at the head, passed 1 of 1 at the base; not run again: 5 new reds confirmed/);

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

test('a file run alone gives its failing tests with reasons, the tree\'s path made alike; one that does not finish gives null; one the tree lacks fails nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-'));
  const files = [join(dir, 'packages', 'p', 'test', 'a.test.js'), join(dir, 'packages', 'p', 'test', 'hang.test.js')];
  try {
    mkdirSync(join(dir, 'packages', 'p', 'test'), { recursive: true });
    writeFileSync(files[0], "import { test } from 'node:test';\ntest('ok', () => {});\ntest('red', () => { throw new Error(`no ${import.meta.dirname}/x`); });\n");
    writeFileSync(files[1], 'setInterval(() => {}, 1000);\n');
    const run = (file, timeout = 60_000) => runAlone(dir, { pkg: 'p', pre: [], argv: [process.execPath, '--test', file] }, timeout);
    assert.deepEqual([...run('test/a.test.js')], [['test/a.test.js > red', 'Error: no <tree>/packages/p/test/x']]);
    assert.equal(run('test/hang.test.js', 500), null);
    assert.deepEqual([...run('test/gone.test.js')], []);
  } finally {
    for (const f of files) unlinkSync(f);
    for (const d of [join(dir, 'packages', 'p', 'test'), join(dir, 'packages', 'p'), join(dir, 'packages'), dir]) rmdirSync(d);
  }
});
