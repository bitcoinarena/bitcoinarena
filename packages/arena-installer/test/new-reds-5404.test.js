// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs lists every failure of a PR's CI run by what failed, with the reason CI printed at the head, what the
// merge base's CI run did there, and a test's runs alone at the head and at the base, each verbatim. It compares no text and never fails
// the run itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, build, check, failuresOfRun, jobOf, main, planFor, report, runAlone, testsOf } from '../../../tools/new-reds.mjs';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const T = '2026-12-17T21:49:07.0634211Z ';
/** A node --test log: each failure [file, name, reason, suites] in its tree (under its suites) and in the "failing tests:" list; passed:
 * the names of passing tests. */
const log = (fails, passed = ['a test that passed']) => [
  ...passed.map((p) => `${T}✔ ${p} (12.5ms)`),
  ...fails.flatMap(([, name, , suites = []], i) => [...suites.map((s, d) => `${T}${'  '.repeat(d)}▶ ${s}`), `${T}${'  '.repeat(suites.length)}✖ ${name} (${i + 1}.5ms)`]),
  `${T}ℹ fail ${fails.length}`,
  `${T}\x1b[31m✖ failing tests:\x1b[39m`,
  '',
  ...fails.flatMap(([file, name, why = 'AssertionError [ERR_ASSERTION]: x'], i) => [`${T}test at ${file}:19:1`,
    `${T}\x1b[31m✖ ${name} (${i + 1}.5ms)\x1b[39m`, ...why.split('\n').map((l) => `${T}  ${l}`), `${T}      at TestContext.<anonymous> (file:///w/${file}:20:3)`]),
].join('\n');
/** log() as a step prints it, the runner's time stamp added by runLog. */
const bare = (fails, passed) => log(fails, passed).split('\n').map((l) => l.replace(T, ''));
const strict = (a, b) => `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n${a} !== ${b}\n`;

test('a log gives every failing occurrence with its suites and its reason as printed, and the passing tests by suites and name', () => {
  const { failed, passed } = testsOf(log([['test/a.test.js', 'K-28', 'Error: took 1503 ms in /tmp/arena-test-1AvqPQ/x.js, id 9f86d081884c7d65', ['outer', 'inner']],
    ['test/a.test.js', 'K-28', strict(404, 200)], ['test/b.test.js', 'rock beats scissors (two players)']]));
  assert.deepEqual(failed, [{ key: 'test/a.test.js > outer > inner > K-28', reason: 'Error: took 1503 ms in /tmp/arena-test-1AvqPQ/x.js, id 9f86d081884c7d65' },
    { key: 'test/a.test.js > K-28', reason: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n404 !== 200' },
    { key: 'test/b.test.js > rock beats scissors (two players)', reason: 'AssertionError [ERR_ASSERTION]: x' }]);
  assert.deepEqual([...passed], ['a test that passed']);
  assert.deepEqual([...testsOf('▶ s\n  ✔ inner (1ms)\n✔ s (2ms)').passed], ['s > inner', 's']);
  const diff = 'AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:\n+ actual - expected\n\n  {\n+   a: 1\n-   a: 2\n  }';
  assert.equal(testsOf(log([['test/c.test.js', 'deep', diff]])).failed[0].reason, diff, 'a diff keeps its indentation');
  assert.equal(testsOf(log([])).failed.length, 0);
  assert.equal(testsOf('✖ a failure with no list (2ms)').failed.length, 0);
});

const MB = 'mergebase';
const occ = (t) => (Array.isArray(t) ? { key: t[0], reason: t[1] } : { key: t, reason: 'x' });
/** A job as jobOf gives it, with no failing step: its failing tests (keys or [key, reason]) and passing tests ("<suites> > <name>"). */
const job = (name, conclusion, { failed = [], passed = [] } = {}) => ({ name, conclusion, steps: [], tests: { failed: failed.map(occ), passed: new Set(passed) } });
const plan = (job, file) => file === '?' ? null : ({ pkg: /checks|arena-client/.test(job) ? 'arena-client' : 'arena-node', pre: job.startsWith('suite') ? ['build'] : [], argv: [file] });
/** check() with each file's runs alone given per side: per file a list of [key, reason] (or keys) that fail, or a string for a run with no
 * result; a test not listed passes. */
const judge = (jobs, baseRuns, alone = { head: {}, base: {} }, opts = {}) => {
  const ran = [];
  const runFile = (side, p) => {
    ran.push(`${side} ${p.argv[0]}`);
    const r = alone[side][p.argv[0]] ?? [];
    if (typeof r === 'string') return r;
    return { failed: r.map(occ), passed: new Set(['passes']) };
  };
  const out = check(failuresOfRun(jobs), baseHistory(baseRuns, MB), { plan, runFile, prepare: (side) => { ran.push(`${side} build`); return null; }, ...opts });
  return { out, ran, text: report(out).join('\n'), by: (key) => out.find((r) => r.key === key) };
};

const A = 'test/a.test.js > K-28', B = 'test/b.test.js > slow';
const FORBIDDEN = /no new red|same|known|base red/i;

test('round 5 high 1: a run alone sits next to the CI reason and never replaces it: head CI 404, base CI and both runs alone 500', () => {
  const { by, text } = judge([job('node (3)', 'failure', { failed: [[A, strict(404, 200)]] })], [{ sha: MB, jobs: [job('node (3)', 'failure', { failed: [[A, strict(500, 200)]] })] }],
    { head: { 'test/a.test.js': [[A, strict(500, 200)]] }, base: { 'test/a.test.js': [[A, strict(500, 200)]] } });
  const r = by(A);
  assert.deepEqual([r.reasons, r.base.reasons, r.alone.head.reasons, r.alone.base.reasons].map((x) => x.map((s) => /(\d+) !== 200/.exec(s)[1])), [['404'], ['500'], ['500'], ['500']]);
  assert.match(text, /^1 failures at head: 0 failed only at head, 1 also failed at base \(reasons shown, compare them\), 0 with no base evidence; 0 incomplete jobs$/m);
  const lines = text.split('\n'), at = (label) => lines.findIndex((l) => l.startsWith(`  - ${label}:`));
  assert.ok(lines.slice(at('head CI'), at('base CI')).includes('    404 !== 200'));
  assert.ok(lines.slice(at('base CI'), at('alone at the head')).includes('    500 !== 200'));
  assert.doesNotMatch(text, FORBIDDEN);
});

test('round 5 high 1, occurrences: two failures under one name at the head (404, then 500) and one at the base (500) are counted and all shown', () => {
  const { by, text } = judge([job('node (3)', 'failure', { failed: [[A, strict(404, 200)], [A, strict(500, 200)]] })],
    [{ sha: MB, jobs: [job('node (3)', 'failure', { failed: [[A, strict(500, 200)]] })] }], { head: { 'test/a.test.js': [[A, strict(500, 200)]] }, base: {} });
  assert.equal(by(A).reasons.length, 2);
  assert.match(text, /- head CI: failed, 2 times:\n(.|\n)*404 !== 200(.|\n)*500 !== 200(.|\n)*- base CI: failed there too, 1 time \(node \(3\)\):/);
  assert.match(text, /- alone at the head: failed, 1 time:/);
});

test('round 5 high 2: no text is rewritten, so hex payloads stay apart: \'deadbeef\' at the head, \'abcdefab\' at the base, both shown', () => {
  const head = strict("'deadbeef'", "'ok'"), base = strict("'abcdefab'", "'ok'");
  assert.deepEqual([head, base].map((why) => testsOf(log([['test/a.test.js', 'K-28', why]])).failed[0].reason), [head.trim(), base.trim()]);
  const { text } = judge([job('node (3)', 'failure', { failed: [[A, head]] })], [{ sha: MB, jobs: [job('node (3)', 'failure', { failed: [[A, base]] })] }]);
  assert.ok(text.includes("    'deadbeef' !== 'ok'") && text.includes("    'abcdefab' !== 'ok'"));
  assert.doesNotMatch(text, /<hex>|<n>|<tmp>|<time>/);
  const fenced = judge([job('node (3)', 'failure', { failed: [[A, 'Error: ```js\nx\n```']] })], []).text;
  assert.match(fenced, /\n {4}````\n {4}Error: ```js\n {4}x\n {4}```\n {4}````\n/, 'the fence is longer than any run of backticks in the reason');
});

const at = (line) => `2026-12-18T12:47:01.9406762Z ${line}`;
/** A job's log: each step [command, its output lines, whether it fails]. */
const runLog = (...steps) => steps.flatMap(([cmd, out, fails = true]) => [at(`##[group]Run ${cmd}`), at('shell: /usr/bin/bash -e {0}'), at('##[endgroup]'),
  ...out.map(at), ...(fails ? [at('##[error]Process completed with exit code 1.')] : [])]).join('\n');
const oneStep = (jobName, stepName, out) => jobOf({ name: jobName, conclusion: 'failure', steps: [{ name: stepName, conclusion: 'failure' }] }, runLog([stepName, out]));
const G = 'checks > step "guard"';
const steps = (head, base) => judge([oneStep('checks', 'guard', head)], [{ sha: MB, jobs: [oneStep('checks', 'guard', base)] }]);

test('round 5 high 3: a step\'s ##[error] lines are shown as printed at the head and at the base', () => {
  const { by, text, ran } = steps(['##[error]new'], ['##[error]old']);
  assert.deepEqual([by(G).lines, by(G).base.lines], [['##[error]new'], ['##[error]old']]);
  assert.match(text, /- step "guard" of checks\n {2}- head CI: failed \(exit code 1\):\n {4}```\n {4}##\[error\]new\n {4}```\n {2}- base CI: failed there too: failed \(exit code 1\):\n {4}```\n {4}##\[error\]old/);
  assert.deepEqual(ran, [], 'a step is never run alone');
  assert.doesNotMatch(text, /alone/);
});

test('round 5 high 3: a silent failed step says it printed no error lines, next to the base\'s diagnostic', () => {
  const { text } = steps([], ['money guard: 1 file pays out of thin air']);
  assert.match(text, /- head CI: failed \(exit code 1\), printed no error lines\n {2}- base CI: failed there too: failed \(exit code 1\):\n {4}```\n {4}money guard: 1 file pays out of thin air/);
});

test('round 5 high 3: a crash line after a named failure is shown on the step, as are its tests on their own', () => {
  const out = bare([['test/z.test.js', 'z']]).concat(['FATAL unexpected crash']);
  const j = oneStep('suite (arena-client)', 'npm test', out);
  assert.deepEqual(j.steps[0].lines, ['FATAL unexpected crash']);
  const { text } = judge([j], [{ sha: MB, jobs: [oneStep('suite (arena-client)', 'npm test', bare([['test/z.test.js', 'z']]))] }]);
  assert.match(text, /- step "npm test" of suite \(arena-client\)\n {2}- head CI: failed \(exit code 1\); names 1 failing test\(s\), listed on their own:\n {4}```\n {4}FATAL unexpected crash/);
  assert.match(text, /- base CI: failed there too: failed \(exit code 1\), printed no error lines; names 1 failing test\(s\)/);
  assert.match(text, /- test test\/z\.test\.js > z \(suite \(arena-client\)\)/);
});

test('round 5 low: a guard step that went from two violations to one shows both lists as printed', () => {
  const headers = (...files) => [`${files.length} source file(s) without the license header`, ...files.map((f) => `  ${f}`)];
  const { text, by } = steps(headers('a.js'), headers('a.js', 'b.js'));
  assert.deepEqual([by(G).lines, by(G).base.lines], [headers('a.js'), headers('a.js', 'b.js')]);
  assert.doesNotMatch(text, FORBIDDEN);
});

test('a step\'s lines leave out the runner\'s and the test runner\'s own lines; a long output shows its first and last lines', () => {
  const j = oneStep('checks', 'guard', ['##[group]details', '✔ fine (1ms)', 'ℹ tests 1', '▶ suite', '', 'real problem', '##[endgroup]', '##[error]bad']);
  assert.deepEqual(j.steps[0].lines, ['real problem', '##[error]bad']);
  const many = Array.from({ length: 50 }, (_, i) => `line ${i}`);
  const { text } = steps(many, []);
  assert.match(text, /line 9\n {4}… 20 more lines …\n {4}line 30\n/);
  assert.ok(text.includes('line 49') && !text.includes('line 10\n'));
});

test('a job with two failing steps, each naming a failure, gives both with their suites', () => {
  const j = jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'failure' }] },
    runLog(['a', bare([['test/a.test.js', 'x', 'Error: a', ['s']]])], ['b', [...bare([['test/b.test.js', 'y', 'Error: b', ['t']]]), 'done']]));
  assert.deepEqual(j.tests.failed, [{ key: 'test/a.test.js > s > x', reason: 'Error: a' }, { key: 'test/b.test.js > t > y', reason: 'Error: b' }]);
  assert.deepEqual(j.steps.map((s) => [s.named, s.lines]), [[1, []], [1, ['done']]]);
});

test('exit lines that do not pair up with the failing steps leave each step\'s lines out, said so', () => {
  const odd = jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'failure' }] }, runLog(['a', ['x']]));
  assert.deepEqual(odd.steps.map((s) => s.lines), [null, null]);
  assert.match(judge([odd], []).text, /- head CI: failed, its lines could not be split out of the job log/);
});

test('base evidence: failed there too, passed there (a passing test in the log, a passing step or job), or none, each said as such', () => {
  const run = [job('node (3)', 'failure', { failed: [A, B, 'test/c.test.js > c'] })];
  const { by, text } = judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', { failed: [A], passed: ['slow'] })] }]);
  assert.deepEqual([A, B, 'test/c.test.js > c'].map((k) => by(k).base.state), ['failed', 'passed', 'none']);
  assert.match(text, /^3 failures at head: 1 failed only at head, 1 also failed at base \(reasons shown, compare them\), 1 with no base evidence; 0 incomplete jobs$/m);
  assert.match(by('test/c.test.js > c').base.why, /not in the log of node \(3\) at the merge base/);
  assert.equal(judge(run, []).by(A).base.state, 'none', 'no CI run at the merge base');
  const older = { sha: 'older', jobs: [job('node (3)', 'failure', { failed: [A] })] };
  assert.equal(judge(run, [older]).by(A).base.state, 'none', 'a run at another commit says nothing');
  assert.equal(judge(run, [{ sha: MB, jobs: [job('node (3)', 'cancelled', { failed: [A] })] }]).by(A).base.state, 'none', 'nor does a cancelled job');
  const failedJob = judge([{ name: 'node (6)', conclusion: 'failure', steps: [], tests: null }], [{ sha: MB, jobs: [job('node (6)', 'success')] }]);
  assert.equal(failedJob.by('job node (6)').base.why, 'that job passed there');
  const skipped = judge([oneStep('checks', 'guard', ['x'])], [{ sha: MB, jobs: [jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'guard', conclusion: 'skipped' }] }, null)] }]);
  assert.deepEqual(skipped.by(G).base, { state: 'none', why: 'that step there: skipped' });
});

test('base evidence for a node shard is any shard\'s: a PR that adds a file moves the others to another shard', () => {
  const run = [job('node (3)', 'failure', { failed: [A, B] })];
  const { by } = judge(run, [{ sha: MB, jobs: [job('node (4)', 'failure', { failed: [A] }), job('node (2)', 'success', { passed: ['slow'] })] }]);
  assert.deepEqual([by(A).base.state, by(A).base.jobs, by(B).base.state, by(B).base.why], ['failed', ['node (4)'], 'passed', 'passed there (node (2))']);
  assert.equal(judge([job('suite (arena-client)', 'failure', { failed: [A] })], [{ sha: MB, jobs: [job('node (4)', 'failure', { failed: [A] })] }]).by(A).base.state, 'none',
    'another package\'s job is no evidence');
});

test('round 5 medium: a run whose needed jobs were only skipped, cancelled or timed out lists each as incomplete; the counts say so', () => {
  const { text } = judge([job('checks', 'skipped'), job('node (5)', 'cancelled'), job('node (2)', 'timed_out', { failed: [A] })], [{ sha: MB, jobs: [job('node (2)', 'failure', { failed: [A] })] }]);
  assert.match(text, /^1 failures at head: 0 failed only at head, 1 also failed at base \(reasons shown, compare them\), 0 with no base evidence; 3 incomplete jobs$/m);
  assert.match(text, /### incomplete jobs \(3\)\n- job checks: skipped; no completed CI run of checks at the merge base\n- job node \(5\): cancelled; no completed CI run of node \(5\) at the merge base\n- job node \(2\): timed_out; that job there: failure/);
  assert.doesNotMatch(text, FORBIDDEN);
  assert.deepEqual(report([]), ['0 failures at head: 0 failed only at head, 0 also failed at base (reasons shown, compare them), 0 with no base evidence; 0 incomplete jobs']);
});

test('runs alone: once per file and side; the base only for a test that failed alone at the head; each outcome as it came', () => {
  const C = 'test/c.test.js > hang', D = 'test/a.test.js > passes', E = 'test/e.test.js > e';
  const { by, ran, text } = judge([job('node (3)', 'failure', { failed: [A, D, B, C, E] })], [], {
    head: { 'test/a.test.js': [[A, 'Error: head']], 'test/b.test.js': [[B, 'Error: b']], 'test/c.test.js': 'did not run to its counts', 'test/e.test.js': [] },
    base: { 'test/a.test.js': [], 'test/b.test.js': 'test/b.test.js is not in the base tree' } });
  assert.deepEqual(ran, ['head test/a.test.js', 'base test/a.test.js', 'head test/b.test.js', 'base test/b.test.js', 'head test/c.test.js', 'head test/e.test.js']);
  assert.deepEqual([A, D, B, C, E].map((k) => [by(k).alone.head.state, by(k).alone.base.state]),
    [['failed', 'absent'], ['passed', 'not run'], ['failed', 'no result'], ['no result', 'not run'], ['absent', 'not run']]);
  assert.equal(by(A).reasons[0], 'x', 'the CI reason stays the CI reason');
  assert.match(text, /- alone at the base: no result: test\/b\.test\.js is not in the base tree/);
  assert.match(text, /- alone at the base: not run: it did not fail alone at the head/);
});

test('runs alone: the tests that did not fail at the base run first, files with no build step before any build, and past the budget none starts', () => {
  const F = 'test/f.test.js > f', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', { failed: [F] }), job('node (3)', 'failure', { failed: [A, B] })];
  const base = [{ sha: MB, jobs: [job('node (3)', 'failure', { failed: [A], passed: ['slow'] })] }];
  const alone = { head: { 'test/a.test.js': [A], 'test/b.test.js': [B], 'test/f.test.js': [F] }, base: {} };
  assert.deepEqual(judge(run, base, alone).ran, ['head test/b.test.js', 'base test/b.test.js', 'head test/a.test.js', 'base test/a.test.js', 'head build',
    'head test/f.test.js', 'base build', 'base test/f.test.js']);
  let t = 0;
  const late = judge(run, base, alone, { now: () => (t += 10), deadline: 15 });
  assert.deepEqual(late.ran, ['head test/b.test.js']);
  assert.deepEqual([B, A, F].map((k) => late.by(k).alone), [{ head: { state: 'failed', reasons: ['x'] }, base: { state: 'not run', why: 'over the time budget' } },
    { head: { state: 'not run', why: 'over the time budget' } }, { head: { state: 'not run', why: 'over the time budget' } }]);
  assert.match(late.text, /- alone at the head: not run: over the time budget\n(?! {2}- alone at the base)/);
  const broken = judge([job('suite (arena-client)', 'failure', { failed: [F, Z] })], [], { head: { 'test/f.test.js': [F], 'test/z.test.js': [Z] }, base: {} },
    { prepare: (side) => (side === 'base' ? 'node tools/bundle.js: exit 1 SyntaxError' : null) });
  assert.deepEqual(broken.out.filter((r) => r.kind === 'test').map((r) => r.alone.base.why), ['the build at the base failed: node tools/bundle.js: exit 1 SyntaxError', 'the build at the base failed: node tools/bundle.js: exit 1 SyntaxError']);
  assert.equal(judge([job('node (3)', 'failure', { failed: ['? > orphan'] })], []).out[0].alone.head.why, 'no package runs its file');
});

test('a build that fails or runs past its time is named; the time left is taken again before each command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-build-'));
  try {
    mkdirSync(join(dir, 'packages', 'p'), { recursive: true });
    assert.equal(build(dir, { pkg: 'p', pre: ['true'] }, () => 5000), null);
    assert.match(build(dir, { pkg: 'p', pre: ['true', 'echo broke >&2; exit 3'] }, () => 5000), /exit 3 broke$/);
    const t0 = Date.now();
    assert.match(build(dir, { pkg: 'p', pre: ['sleep 30'] }, () => 500), /stopped \(SIGKILL\)/);
    assert.ok(Date.now() - t0 < 10_000);
    assert.equal(build(dir, { pkg: 'p', pre: ['true'] }, () => 0), 'true: not started, over the time budget');
    let calls = 0;
    assert.equal(build(dir, { pkg: 'p', pre: ['true', 'true'] }, () => (calls++ ? 0 : 5000)), 'true: not started, over the time budget');
  } finally { rmdirSync(join(dir, 'packages', 'p')); rmdirSync(join(dir, 'packages')); rmdirSync(dir); }
});

/** main() against a mocked Actions API: run 1 at the head, run 2 at the merge base. */
async function cli(api, args = []) {
  const fetched = [], said = [], ok = (body) => ({ ok: true, json: async () => body, text: async () => body });
  const summaryFile = join(mkdtempSync(join(tmpdir(), 'new-reds-cli-')), 'summary.md');
  const saved = { fetch: globalThis.fetch, log: console.log, token: process.env.GH_TOKEN, summary: process.env.GITHUB_STEP_SUMMARY };
  globalThis.fetch = async (url) => {
    const path = url.replace('https://api.github.com/repos/o/r/', '');
    fetched.push(path);
    return ok(path.startsWith('actions/workflows/7/runs?') ? { workflow_runs: [{ id: 2, head_sha: new URL(url).searchParams.get('head_sha') }] } : api[path]);
  };
  console.log = (s) => said.push(s);
  Object.assign(process.env, { GH_TOKEN: 't', GITHUB_STEP_SUMMARY: summaryFile });
  let code;
  try {
    code = await main(['--run', '1', '--base', 'main', '--repo', 'o/r', '--base-dir', ROOT, ...args]);
  } finally {
    globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const [k, v] of [['GH_TOKEN', saved.token], ['GITHUB_STEP_SUMMARY', saved.summary]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const summary = readFileSync(summaryFile, 'utf8');
  unlinkSync(summaryFile); rmdirSync(join(summaryFile, '..'));
  return { code, fetched, said, summary };
}
const apiJob = (id, name, conclusion, stepName = 'npm test') => ({ id, name, status: 'completed', conclusion, steps: [{ name: stepName, conclusion: conclusion === 'skipped' ? 'skipped' : conclusion }] });

test('the CLI exits 0, prints every view, reads the base logs of the jobs that did not pass at the head (every shard for a shard), and its footer counts what ran', async () => {
  const { code, fetched, summary, said } = await cli({
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(11, 'checks', 'failure', 'guard'), apiJob(12, 'node (3)', 'failure'), apiJob(13, 'node (1)', 'success'),
      apiJob(14, 'suite (arena-web)', 'success'), { id: 15, name: 'new-reds', status: 'in_progress', conclusion: null, steps: [] }] },
    'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(21, 'checks', 'failure', 'guard'), apiJob(22, 'node (3)', 'success'), apiJob(23, 'node (1)', 'failure'),
      apiJob(24, 'suite (arena-web)', 'failure')] },
    'actions/jobs/11/logs': runLog(['guard', ['##[error]new']]), 'actions/jobs/21/logs': runLog(['guard', ['##[error]old']]),
    'actions/jobs/12/logs': runLog(['npm test', bare([['test/no-such-file.test.js', 'red', strict(404, 200)]])]),
    'actions/jobs/22/logs': runLog(['npm test', bare([], ['red']), false]), 'actions/jobs/23/logs': runLog(['npm test', bare([])]),
  });
  assert.equal(code, 0);
  assert.deepEqual(fetched.filter((p) => p.endsWith('/logs')).sort(), ['actions/jobs/11/logs', 'actions/jobs/12/logs', 'actions/jobs/21/logs', 'actions/jobs/22/logs', 'actions/jobs/23/logs']);
  const lines = summary.split('\n');
  assert.equal(lines[0], '3 failures at head: 2 failed only at head, 1 also failed at base (reasons shown, compare them), 0 with no base evidence; 0 incomplete jobs');
  assert.match(summary, /- test test\/no-such-file\.test\.js > red \(node \(3\)\)\n {2}- head CI: failed, 1 time:\n {4}```\n {4}AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal:\n {4}\n {4}404 !== 200\n {4}```\n {2}- base CI: passed there \(node \(3\)\)\n {2}- alone at the head: no result: test\/no-such-file\.test\.js is not in the head tree\n {2}- alone at the base: not run: it did not fail alone at the head/);
  assert.match(summary, /##\[error\]new(.|\n)*##\[error\]old/);
  assert.ok(lines.includes('Run alone: no test file.'), 'a file not in the tree is no run');
  assert.doesNotMatch(summary, FORBIDDEN);
  assert.ok(!said.some((l) => /::warning::/.test(l)));
});

test('the CLI with no time budget runs nothing alone and says how many tests that left', async () => {
  const { summary } = await cli({
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(12, 'node (3)', 'failure')] }, 'actions/runs/2/jobs?per_page=100': { jobs: [] },
    'actions/jobs/12/logs': runLog(['npm test', bare([['test/x.test.js', 'red'], ['test/y.test.js', 'red']])]),
  }, ['--budget-min', '0']);
  assert.match(summary, /\nRun alone: no test file\.\n2 test\(s\) not run alone at one side or both: over the time budget of 0 min\.\n/);
});

test('the CLI with only skipped needs: no failure, one incomplete job, and a footer that claims no run alone', async () => {
  const { code, summary } = await cli({
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(11, 'checks', 'skipped'), apiJob(12, 'node (3)', 'success')] },
    'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(21, 'checks', 'success')] },
  });
  assert.equal(code, 0);
  assert.match(summary, /^0 failures at head: 0 failed only at head, 0 also failed at base \(reasons shown, compare them\), 0 with no base evidence; 1 incomplete jobs\n/);
  assert.match(summary, /- job checks: skipped; that job there: success/);
  assert.match(summary, /\nRun alone: no test file\.\n/);
  assert.doesNotMatch(summary, /Run alone: \d/);
  assert.doesNotMatch(summary, FORBIDDEN);
});

test('cost: the job runs only when a job it needs did not succeed, a cancelled or skipped one included, and it never fails the run', () => {
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const block = yml.slice(yml.indexOf('\n  new-reds:'));
  const cond = /\n {4}if: \$\{\{ (.+) \}\}/.exec(block)[1], needs = /\n {4}needs: \[(.+)\]/.exec(block)[1].split(', ');
  assert.match(block, /\n {4}continue-on-error: true\n/);
  const runs = (results) => new Function('cancelled', 'github', 'needs', `return ${cond.replace(/([!=])=/g, '$1==')}`)(() => false, { event_name: 'pull_request' },
    Object.fromEntries(needs.map((n) => [n, { result: results[n] ?? 'success' }])));
  assert.equal(runs({}), false);
  for (const n of needs) for (const r of ['failure', 'cancelled', 'skipped']) assert.equal(runs({ [n]: r }), true, `${n} ${r}`);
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

test('a file run alone gives its tests with the reasons as printed; one that does not finish gives why, and leaves no process behind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'new-reds-'));
  const dirs = { head: join(root, 'head'), base: join(root, 'base') }, t = (side) => join(dirs[side], 'packages', 'p', 'test');
  const files = [join(t('head'), 'a.test.js'), join(t('head'), 'hang.test.js')];
  try {
    for (const side of ['head', 'base']) mkdirSync(t(side), { recursive: true });
    writeFileSync(files[0], "import { test } from 'node:test';\ntest('ok', () => {});\ntest('red', () => { throw new Error(`no ${import.meta.dirname}/x`); });\n");
    writeFileSync(files[1], `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'pid'))}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    const run = (side, file, timeout = 60_000) => runAlone(dirs[side], { pkg: 'p', pre: [], argv: [process.execPath, '--test', file] }, timeout);
    const a = run('head', 'test/a.test.js');
    assert.deepEqual([a.failed, [...a.passed]], [[{ key: 'test/a.test.js > red', reason: `Error: no ${t('head')}/x` }], ['ok']]);
    assert.equal(run('head', 'test/hang.test.js', 2000), 'did not run to its counts');
    const pid = Number(readFileSync(join(root, 'pid'), 'utf8'));
    const alive = () => { try { const st = readFileSync(`/proc/${pid}/stat`, 'utf8'); return st[st.lastIndexOf(')') + 2] !== 'Z'; } catch { return false; } };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(!alive(), 'the test file\'s own process is gone too');
  } finally {
    for (const f of [...files, join(root, 'pid')]) unlinkSync(f);
    for (const side of ['head', 'base']) for (const d of [t(side), join(dirs[side], 'packages', 'p'), join(dirs[side], 'packages'), dirs[side]]) rmdirSync(d);
    rmdirSync(root);
  }
});
