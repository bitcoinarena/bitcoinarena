// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs sorts the failures of a PR's CI run into new reds, uncertain ones and base reds, and never fails the
// run itself. A test's file runs alone at the PR's head and at the merge base; a failing step that names no test is compared by its lines
// with that step in the merge base's CI run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, build, check, failuresOf, failuresOfRun, groupOf, jobOf, main, normalize, planFor, report, runAlone } from '../../../tools/new-reds.mjs';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const T = '2026-12-17T21:49:07.0634211Z ';
/** A node --test log: each failure [file, name, reason, suites] in its tree (under its suites) and in the "failing tests:" list. */
const log = (...fails) => [
  `${T}✔ a test that passed (12.5ms)`,
  ...fails.flatMap(([, name, , suites = []], i) => [...suites.map((s, d) => `${T}${'  '.repeat(d)}▶ ${s}`), `${T}${'  '.repeat(suites.length)}✖ ${name} (${i + 1}.5ms)`]),
  `${T}ℹ fail ${fails.length}`,
  `${T}\x1b[31m✖ failing tests:\x1b[39m`,
  '',
  ...fails.flatMap(([file, name, why = 'AssertionError [ERR_ASSERTION]: x'], i) => [`${T}test at ${file}:19:1`,
    `${T}\x1b[31m✖ ${name} (${i + 1}.5ms)\x1b[39m`, `${T}  ${why}`, `${T}      at TestContext.<anonymous> (file:///w/${file}:20:3)`]),
].join('\n');

test('a log names every failing test with its suites and its reason', () => {
  const found = failuresOf(log(['test/a.test.js', 'K-28 no quadratic regex', 'Error: took 1503 ms in /tmp/arena-test-1AvqPQ/x.js, id 9f86d081884c7d65'],
    ['test/b.test.js', 'rock beats scissors (two players)']));
  assert.deepEqual(found, [{ key: 'test/a.test.js > K-28 no quadratic regex', reason: 'Error: took <n> ms in <tmp>, id <hex>' },
    { key: 'test/b.test.js > rock beats scissors (two players)', reason: 'AssertionError [ERR_ASSERTION]: x' }]);
  assert.equal(failuresOf(log()).length, 0);
  assert.equal(failuresOf('✖ a failure with no list (2ms)').length, 0);
});

const MB = 'mergebase';
const occ = (t) => (Array.isArray(t) ? { key: t[0], reason: t[1] } : { key: t, reason: 'x' });
/** A step of a job as jobOf gives it: failing unless told otherwise, with the tests its output names and the lines it prints. */
const step = (name, { tests = [], lines = [], conclusion = 'failure' } = {}) => ({ name, conclusion, tests: tests.map(occ), lines });
const npm = (...tests) => step('npm test', { tests });
const job = (name, conclusion, ...steps) => ({ name, conclusion, steps, tests: steps.flatMap((s) => s.tests) });
const plan = (job, file) => ({ pkg: /checks|arena-client/.test(job) ? 'arena-client' : 'arena-node', pre: job.startsWith('suite') ? ['build'] : [], argv: [file] });
/** check() with each file's runs alone given per side: per file a list of results (one per run, the last repeating), each the failing
 * keys (or [key, reason] pairs), or null for a run that did not finish. */
const judge = (jobs, baseRuns, alone, opts = {}) => {
  const ran = [], count = {};
  const runFile = (side, p) => {
    ran.push(`${side} ${p.argv[0]}`);
    const n = count[`${side} ${p.argv[0]}`] = (count[`${side} ${p.argv[0]}`] ?? -1) + 1;
    const runs = alone[side][p.argv[0]] ?? [[]], r = runs[Math.min(n, runs.length - 1)];
    return r === null ? 'did not run to its counts' : r.map(occ);
  };
  const out = check(failuresOfRun(jobs), baseHistory(baseRuns, MB), { plan, runFile, prepare: (side) => { ran.push(`${side} build`); return null; }, ...opts });
  return { verdicts: Object.fromEntries(out.map((r) => [r.key, r.verdict])), ran, out };
};

const A = 'test/a.test.js > K-28', B = 'test/b.test.js > slow', C = 'test/c.test.js > hang';

test('high 1: a reason keeps the values an assertion compares; only volatile fields are made alike', () => {
  assert.notEqual(normalize('AssertionError: 500 !== 200'), normalize('AssertionError: 404 !== 200'));
  assert.equal(normalize('Error: took 512 ms'), normalize('Error: took 498 ms'));
  assert.equal(normalize('Error: at 2026-12-18T16:23:28.4560564Z on 127.0.0.1:41235 (pid 4242) in /tmp/arena-test-1AvqPQ/x.js, id 9f86d081884c7d65, now 1765000000000'),
    'Error: at <time> on 127.0.0.1:<port> (pid <pid>) in <tmp>, id <hex>, now <time>');
  assert.equal(normalize('seat 3f2a9c1e-77b0-4c2d-9e51-0a8b7c6d5e4f: 100000000 !== 99999999'), 'seat <uuid>: 100000000 !== 99999999');
  const run = [job('node (3)', 'failure', npm(A, B))];
  const { verdicts } = judge(run, [], {
    head: { 'test/a.test.js': [[[A, normalize('AssertionError: 500 !== 200')]]], 'test/b.test.js': [[[B, normalize('Error: took 512 ms')]]] },
    base: { 'test/a.test.js': [[[A, normalize('AssertionError: 404 !== 200')]]], 'test/b.test.js': [[[B, normalize('Error: took 498 ms')]]] } });
  assert.deepEqual(verdicts, { [A]: 'changed', [B]: 'base' });
});

test('alone at the head and at the base: fails at both is a base red, at the head only new, no finish unknown', () => {
  const { verdicts, ran } = judge([job('node (3)', 'failure', npm(A, B, C, 'test/e.test.js > e'))], [], {
    head: { 'test/a.test.js': [[A]], 'test/b.test.js': [[B]], 'test/c.test.js': [null], 'test/e.test.js': [['test/e.test.js > e']] },
    base: { 'test/a.test.js': [[A]], 'test/b.test.js': [[]], 'test/e.test.js': [null] },
  });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'new', [C]: 'unknown', 'test/e.test.js > e': 'unknown' });
  assert.ok(!ran.includes('base test/c.test.js'), 'the base runs only a file that failed at the head');
  assert.deepEqual(['a', 'b'].map((x) => ran.filter((r) => r === `head test/${x}.test.js`).length), [1, 3], 'a base red runs once at the head, a new red three times');
});

test('CI run 50311939350: a test that fails some of its three runs alone at the head is flaky with its counts, uncertain', () => {
  const { verdicts, out } = judge([job('node (7)', 'failure', npm(A, B))], [],
    { head: { 'test/a.test.js': [[A], [], [A]], 'test/b.test.js': [[B]] }, base: { 'test/a.test.js': [[]], 'test/b.test.js': [[]] } });
  assert.deepEqual(verdicts, { [A]: 'flaky', [B]: 'new' });
  assert.equal(out.find((r) => r.key === A).how, 'failed 2 of 3 run(s) alone at the head');
  assert.equal(out.find((r) => r.key === B).how, 'failed 3 of 3 run(s) alone at the head, passed 3 of 3 alone at the base');
  assert.deepEqual(['flaky', 'new'].map(groupOf), ['uncertain', 'new']);
});

test('finding 1: only CI at the merge base settles a failure; an older base run that had it, or a cancelled job, settles nothing', () => {
  const run = [job('node (3)', 'failure', npm(A))];
  const alone = { head: { 'test/a.test.js': [[A]] }, base: { 'test/a.test.js': [[]] } };
  const older = { sha: 'older', jobs: [job('node (3)', 'failure', npm(A))] }, green = { sha: MB, jobs: [job('node (3)', 'success')] };
  assert.deepEqual(judge(run, [older, green], alone).verdicts, { [A]: 'new' });
  assert.deepEqual(judge(run, [{ sha: MB, jobs: [job('node (3)', 'cancelled', npm(A))] }], alone).verdicts, { [A]: 'new' });
  const { verdicts, ran } = judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', npm(A))] }], alone);
  assert.deepEqual([verdicts, ran], [{ [A]: 'base' }, []], 'the same failure at the merge base needs no rerun');
  assert.deepEqual(judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', npm([A, 'another reason']))] }], alone).verdicts, { [A]: 'new' },
    'the same test failing at the merge base for another reason is no shortcut');
});

test('high 2: every occurrence of a test name stays, with its suites; an added failure under a name that already fails is new', () => {
  const found = failuresOf(log(['test/d.test.js', 'red', 'Error: old problem', ['outer', 'inner']], ['test/d.test.js', 'red', 'Error: new problem', ['other']],
    ['test/d.test.js', 'red', 'Error: top']));
  assert.deepEqual(found.map((f) => f.key), ['test/d.test.js > outer > inner > red', 'test/d.test.js > other > red', 'test/d.test.js > red']);
  const R = 'test/d.test.js > red', added = [R, 'Error: new problem'], old = [R, 'Error: old problem'];
  const run = [job('node (3)', 'failure', npm(added, old))];
  const alone = { head: { 'test/d.test.js': [[added, old]] }, base: { 'test/d.test.js': [[old]] } };
  const nths = (out) => out.map((r) => [r.nth, r.verdict]);
  assert.deepEqual(nths(judge(run, [], alone).out), [[1, 'new'], [2, 'base']]);
  const ci = judge(run, [{ sha: MB, jobs: [job('node (3)', 'failure', npm(old))] }], alone).out;
  assert.deepEqual(nths(ci), [[1, 'new'], [2, 'base']]);
  assert.equal(ci[1].how, 'the same failure in CI at the merge base');
  assert.match(report(ci)[3], /test\/d.test.js > red \(node \(3\)\): failed 3 of 3/);
  assert.match(report(ci).at(-1), /test\/d.test.js > red \(occurrence 2\) \(node \(3\)\): the same failure in CI/);
  const twice = [job('node (3)', 'failure', npm(old, old))];
  const twiceAlone = { head: { 'test/d.test.js': [[old, old]] }, base: { 'test/d.test.js': [[old]] } };
  assert.deepEqual(nths(judge(twice, [{ sha: MB, jobs: [job('node (3)', 'failure', npm(old))] }], twiceAlone).out), [[1, 'base'], [2, 'new']],
    'the same failure twice where the merge base had it once');
  assert.deepEqual(nths(judge(twice, [], { head: { 'test/d.test.js': [[old]] }, base: { 'test/d.test.js': [[old]] } }).out), [[1, 'base'], [2, 'passes alone']],
    'a run alone that fails the name once passes its second occurrence');
});

const at = (line) => `2026-12-18T12:47:01.9406762Z ${line}`;
/** A job's log: each step [command, its output lines, whether it fails]. */
const runLog = (...steps) => steps.flatMap(([cmd, out, fails = true]) => [at(`##[group]Run ${cmd}`), at('shell: /usr/bin/bash -e {0}'), at('##[endgroup]'),
  ...out.map(at), ...(fails ? [at('##[error]Process completed with exit code 1.')] : [])]).join('\n');
const LICENCE = 'python3 tools/license-headers.py --check';
const headers = (...files) => [LICENCE, [`${files.length} source file(s) without the license header`, ...files.map((f) => `  ${f}`)]];
const checks = (...steps) => jobOf({ name: 'checks', conclusion: 'failure', steps: steps.map(([name, conclusion]) => ({ name, conclusion })) },
  runLog(...steps.filter(([, c]) => c === 'failure').map(([, , s]) => s)));

test('high 3: a failing step that names no test is compared by the lines it prints with that step in the merge base\'s run', () => {
  const G = 'checks > step "licence headers"';
  const verdictOf = (head, ...base) => {
    const { verdicts, out, ran } = judge([head], base.length ? [{ sha: MB, jobs: base }] : [], { head: {}, base: {} });
    assert.deepEqual(ran, [], 'a step is never run alone');
    return [verdicts[G], out[0].how];
  };
  const old = checks(['licence headers', 'failure', headers('a.js')]), both = checks(['licence headers', 'failure', headers('a.js', 'b.js')]);
  const [v1, how1] = verdictOf(both, old);
  assert.equal(v1, 'new', 'an old violation plus a new one');
  assert.match(how1, /prints 2 line\(s\) that step in the merge base's CI run did not: 2 source file\(s\) without the license header \/ b\.js/);
  assert.deepEqual(verdictOf(old, checks(['licence headers', 'failure', headers('a.js')])), ['base', "the merge base's CI run failed that step with the same lines"]);
  assert.deepEqual(verdictOf(old), ['unknown', 'no completed CI run of that job at the merge base'], 'an unchanged step with no base history');
  assert.deepEqual(verdictOf(old, checks(['money guard', 'failure', ['npm run guard', ['money guard: 1 file']]], ['licence headers', 'skipped'])),
    ['unknown', "that step in the merge base's CI run: skipped"]);
  assert.equal(verdictOf(old, checks(['licence headers', 'success']))[0], 'new');

  const suite = (out) => jobOf({ name: 'suite (arena-client)', conclusion: 'failure', steps: [{ name: 'npm test', conclusion: 'failure' }] }, runLog(['npm test', out]));
  const named = suite(log(['test/z.test.js', 'z']).split('\n').map((l) => l.replace(T, '')));
  const crash = suite(['> node tools/bundle.js', 'SyntaxError: Unexpected token (12:4)', '    at parse (tools/bundle.js:3:1)']);
  assert.deepEqual([named.steps[0].tests, crash.steps[0].tests], [[{ key: 'test/z.test.js > z', reason: 'AssertionError [ERR_ASSERTION]: x' }], []]);
  const { verdicts, out } = judge([crash], [{ sha: MB, jobs: [named] }], { head: {}, base: {} });
  assert.deepEqual(verdicts, { 'suite (arena-client) > step "npm test"': 'new' }, 'a build crash in place of a named test failure in the same step');
  assert.match(out[0].how, /^prints 2 line\(s\) .*: > node tools\/bundle.js \/ SyntaxError: Unexpected token \(12:4\)$/);
  assert.doesNotMatch(report(out).join('\n'), /alone/, 'a step is never said to have run alone');
});

test('a job log splits at each failing step\'s exit line; parsed once, it gives the step\'s tests and the steps that name none', () => {
  const z = log(['test/bundle-fresh.test.js', 'verify.html a page serves is the build']).split('\n').map((l) => l.replace(T, ''));
  const j = checks(['licence headers', 'failure', headers('a.js')], ['page scripts fresh', 'success'], ['client bundle fresh', 'failure', ['node --test test/bundle-fresh.test.js', z]]);
  assert.deepEqual(failuresOfRun([j]).map((f) => [f.key, f.kind]), [['checks > step "licence headers"', 'step'], ['test/bundle-fresh.test.js > verify.html a page serves is the build', 'test']]);
  assert.deepEqual(j.steps[0].lines, ['1 source file(s) without the license header', 'a.js']);
  const odd = jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'licence headers', conclusion: 'failure' }, { name: 'client bundle fresh', conclusion: 'failure' }] },
    runLog(headers('a.js')));
  assert.deepEqual(failuresOfRun([odd]).map((f) => [f.key, f.lines]), [['checks > step "client bundle fresh"', null], ['checks > step "licence headers"', null]],
    'exit lines that do not pair up with the failing steps leave every one of them, its lines unknown');
  const known = checks(['licence headers', 'failure', headers('a.js')], ['client bundle fresh', 'failure', ['node --test test/bundle-fresh.test.js', ['broke']]]);
  assert.deepEqual(judge([odd], [{ sha: MB, jobs: [known] }], { head: {}, base: {} }).verdicts,
    { 'checks > step "client bundle fresh"': 'unknown', 'checks > step "licence headers"': 'unknown' });
});

test('high 4: a job that timed out or was cancelled stays listed as incomplete, whatever named failures it also has', () => {
  const timedOut = judge([job('node (2)', 'timed_out', npm(A))], [{ sha: MB, jobs: [job('node (2)', 'failure', npm(A))] }], { head: {}, base: {} });
  assert.deepEqual(timedOut.verdicts, { 'job node (2)': 'incomplete', [A]: 'base' });
  assert.match(timedOut.out.find((r) => r.kind === 'incomplete').how, /timed out.*merge base's CI run: failure/);
  const cancelled = judge([job('node (5)', 'cancelled')], [], { head: {}, base: {} });
  assert.deepEqual(cancelled.verdicts, { 'job node (5)': 'incomplete' });
  assert.deepEqual(report(cancelled.out).slice(0, 3), ['no new red found; 1 uncertain, see below', '', '### uncertain (1)']);
  assert.deepEqual(judge([job('node (6)', 'failure')], [{ sha: MB, jobs: [job('node (6)', 'success')] }], { head: {}, base: {} }).verdicts, { 'job node (6)': 'new' },
    'a failed job with no failing step, against a passing one at the merge base');
});

test('advisory: the summary leads with what it found, never says there is no new red while something is uncertain, and words tests, steps and jobs apart', () => {
  const r = (kind, verdict, more = {}) => ({ key: kind === 'test' ? A : 'x', kind, job: 'node (3)', step: 'npm test', verdict, how: 'how', reason: 'Error: e', ...more });
  assert.deepEqual(report([]), ['no new red found']);
  assert.deepEqual(report([r('test', 'base')]), ['no new red found', '', '### base reds (1)', `- ${A} (node (3)): how: Error: e`]);
  assert.equal(report([r('test', 'flaky'), r('step', 'base')])[0], 'no new red found; 1 uncertain, see below');
  const all = report([r('step', 'new'), r('test', 'passes alone'), r('job', 'unknown'), r('test', 'unconfirmed'), r('test', 'base')]);
  assert.deepEqual(all, ['new reds found: 1; 3 uncertain, see below', '', '### new reds (1)', '- step "npm test" of node (3): how',
    '', '### uncertain (3)', `- [passed alone: order-dependent or flaky] ${A} (node (3)): how: Error: e`, '- [unknown] job node (3): how',
    `- [unconfirmed: past the confirmation cap] ${A} (node (3)): how: Error: e`, '', '### base reds (1)', `- ${A} (node (3)): how: Error: e`]);
  assert.ok(!all.some((l) => /No new red/.test(l)));
});

test('the CLI exits 0 with a new red, and reads the merge base\'s logs only of the jobs that failed in the PR\'s run', async () => {
  const fetched = [], said = [], ok = (body) => ({ ok: true, json: async () => body, text: async () => body });
  const failed = (id, name, stepName) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: stepName, conclusion: 'failure' }] });
  const api = {
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [failed(11, 'checks', 'licence headers'), { id: 12, name: 'node (3)', status: 'completed', conclusion: 'success', steps: [] },
      { id: 13, name: 'new-reds', status: 'in_progress', conclusion: null, steps: [] }] },
    'actions/runs/2/jobs?per_page=100': { jobs: [failed(21, 'checks', 'licence headers'), failed(22, 'node (3)', 'npm test')] },
    'actions/jobs/11/logs': runLog(headers('a.js', 'b.js')), 'actions/jobs/21/logs': runLog(headers('a.js')),
  };
  const summaryFile = join(mkdtempSync(join(tmpdir(), 'new-reds-cli-')), 'summary.md');
  const saved = { fetch: globalThis.fetch, log: console.log, token: process.env.GH_TOKEN, summary: process.env.GITHUB_STEP_SUMMARY };
  globalThis.fetch = async (url) => {
    const path = url.replace('https://api.github.com/repos/o/r/', '');
    fetched.push(path);
    return ok(path.startsWith('actions/workflows/7/runs?') ? { workflow_runs: [{ id: 2, head_sha: new URL(url).searchParams.get('head_sha') }] } : api[path]);
  };
  console.log = (s) => said.push(s);
  Object.assign(process.env, { GH_TOKEN: 't', GITHUB_STEP_SUMMARY: summaryFile });
  try {
    assert.equal(await main(['--run', '1', '--base', 'main', '--repo', 'o/r', '--base-dir', ROOT]), 0);
  } finally {
    globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const [k, v] of [['GH_TOKEN', saved.token], ['GITHUB_STEP_SUMMARY', saved.summary]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const summary = readFileSync(summaryFile, 'utf8').split('\n');
  unlinkSync(summaryFile); rmdirSync(join(summaryFile, '..'));
  assert.deepEqual(fetched.filter((p) => p.endsWith('/logs')), ['actions/jobs/11/logs', 'actions/jobs/21/logs']);
  assert.deepEqual(summary.slice(0, 4), ['new reds found: 1', '', '### new reds (1)',
    '- step "licence headers" of checks: prints 2 line(s) that step in the merge base\'s CI run did not: 2 source file(s) without the license header / b.js']);
  assert.ok(said.includes('::warning::new red: checks > step "licence headers"'));
});

test('finding 3, lead r4: a test that passes its run alone at the head is not run again and is uncertain', () => {
  const D = 'test/d.test.js > order', E = 'test/e.test.js > flaky';
  const { verdicts, ran } = judge([job('node (3)', 'failure', npm(D, E))], [], {
    head: { 'test/d.test.js': [[]], 'test/e.test.js': [[], [E]] }, base: { 'test/e.test.js': [[E]] } });
  assert.deepEqual(verdicts, { [D]: 'passes alone', [E]: 'passes alone' });
  assert.deepEqual(ran, ['head test/d.test.js', 'head test/e.test.js'], 'one run each, none at the base');
  assert.deepEqual(['passes alone', 'changed', 'unknown', 'not checked'].map(groupOf), ['uncertain', 'new', 'uncertain', 'uncertain']);
});

test('replay of 50311939350: a test that fails every run at the head and fails the same way only on a later base run is uncertain', () => {
  const { verdicts, ran, out } = judge([job('node (7)', 'failure', npm(A, B))], [],
    { head: { 'test/a.test.js': [[A]], 'test/b.test.js': [[B]] }, base: { 'test/a.test.js': [[], [A]], 'test/b.test.js': [[]] } });
  assert.deepEqual(verdicts, { [A]: 'base sometimes', [B]: 'new' });
  assert.equal(out[0].how, 'failed 3 of 3 run(s) alone at the head; at the base 1 of 2 the same way');
  assert.deepEqual(['a', 'b'].map((x) => ['head', 'base'].map((side) => ran.filter((r) => r === `${side} test/${x}.test.js`).length)), [[3, 2], [3, 3]],
    'the base runs until it fails the test the same way, at most three times');
});

test('finding 4: failing at both with another reason is a changed failure; the same reason with another temp path is a base red', () => {
  const run = [job('node (3)', 'failure', npm(A, B))];
  const { verdicts, out } = judge(run, [], {
    head: { 'test/a.test.js': [[[A, 'AssertionError: expected 3, got 4']]], 'test/b.test.js': [[[B, "Error: Cannot find module 'ws'"]]] },
    base: { 'test/a.test.js': [[[A, 'AssertionError: expected 3, got 4']]], 'test/b.test.js': [[[B, 'AssertionError: x']]] } });
  assert.deepEqual(verdicts, { [A]: 'base', [B]: 'changed' });
  assert.match(out.find((r) => r.key === B).how, /Cannot find module 'ws'.*AssertionError: x/);
  const reason = (n, i) => failuresOf(log(['test/a.test.js', 'K-28', `Error: ${n} of 4096 opened at /tmp/t-${i}abc/f`]))[0].reason;
  assert.equal(reason(3, 0), reason(3, 1));
  assert.notEqual(reason(3, 0), reason(7, 0));
});

test('finding 5: a build that fails or runs past its time is named, and the failures that need it are unknown', () => {
  const F = 'test/f.test.js > f', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', npm(F)), job('checks', 'failure', step('client bundle fresh', { tests: [Z] }))];
  const alone = { head: { 'test/f.test.js': [[F]], 'test/z.test.js': [[Z]] }, base: { 'test/f.test.js': [[F]], 'test/z.test.js': [[Z]] } };
  const prepare = (side) => (side === 'base' ? 'node tools/bundle.js: exit 1 SyntaxError' : null);
  const { verdicts, out } = judge(run, [], alone, { prepare });
  assert.deepEqual(verdicts, { [F]: 'unknown', [Z]: 'base' });
  assert.match(out.find((r) => r.key === F).how, /build at the base failed: node tools\/bundle.js: exit 1/);
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-build-'));
  try {
    mkdirSync(join(dir, 'packages', 'p'), { recursive: true });
    assert.equal(build(dir, { pkg: 'p', pre: ['true'] }, () => 5000), null);
    assert.match(build(dir, { pkg: 'p', pre: ['true', 'echo broke >&2; exit 3'] }, () => 5000), /exit 3 broke$/);
    const t0 = Date.now();
    assert.match(build(dir, { pkg: 'p', pre: ['sleep 30'] }, () => 500), /stopped \(SIGKILL\)/);
    assert.ok(Date.now() - t0 < 10_000);
    assert.equal(build(dir, { pkg: 'p', pre: ['true'] }, () => 0), 'true: not started, over the time budget');
    const deadline = Date.now() + 300;
    assert.match(build(dir, { pkg: 'p', pre: ['sleep 0.21', 'sleep 0.22'] }, () => deadline - Date.now()), /^sleep 0.22: (stopped \(SIGKILL\)|not started, over the time budget)/,
      'the time left is taken again before each command');
  } finally { rmdirSync(join(dir, 'packages', 'p')); rmdirSync(join(dir, 'packages')); rmdirSync(dir); }
});

test('files with no build step run first, a build runs once per side and package, and past the deadline a failure is not checked', () => {
  const F = 'test/f.test.js > f', G = 'test/g.test.js > g', Z = 'test/z.test.js > z';
  const run = [job('suite (arena-client)', 'failure', npm(F, G)), job('checks', 'failure', step('client bundle fresh', { tests: [Z] }))];
  const alone = { head: { 'test/z.test.js': [[Z]], 'test/f.test.js': [[F]], 'test/g.test.js': [[G]] }, base: { 'test/z.test.js': [[Z]], 'test/f.test.js': [[F]], 'test/g.test.js': [[G]] } };
  assert.deepEqual(judge(run, [], alone).ran, ['head test/z.test.js', 'base test/z.test.js', 'head build', 'head test/f.test.js', 'base build',
    'base test/f.test.js', 'head test/g.test.js', 'base test/g.test.js']);
  let t = 0;
  const { verdicts } = judge(run, [], alone, { now: () => (t += 10), deadline: 25 });
  assert.deepEqual(verdicts, { [Z]: 'base', [F]: 'not checked', [G]: 'not checked' });
});

test('the job\'s cost: past 5 confirmed new reds the rest run once on each side and are unconfirmed', () => {
  const keys = 'pqrstuv'.split('').map((x) => `test/${x}.test.js > ${x}`), file = (k) => k.split(' > ')[0];
  const { verdicts, ran, out } = judge([job('node (3)', 'failure', npm(...keys))], [], { head: Object.fromEntries(keys.map((k) => [file(k), [[k]]])), base: {} });
  assert.deepEqual(Object.values(verdicts), [...keys.slice(0, 5).map(() => 'new'), 'unconfirmed', 'unconfirmed']);
  assert.deepEqual(keys.map((k) => ran.filter((r) => r === `head ${file(k)}`).length), [3, 3, 3, 3, 3, 1, 1]);
  assert.match(out[6].how, /failed 1 of 1 run\(s\) alone at the head, passed 1 of 1 alone at the base; not run again: 5 new reds confirmed/);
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

test('a file run alone gives its failing tests, the tree\'s path made alike; one that does not finish gives why; a missing file passes only at the base when the PR adds it', () => {
  const root = mkdtempSync(join(tmpdir(), 'new-reds-'));
  const dirs = { head: join(root, 'head'), base: join(root, 'base') }, t = (side) => join(dirs[side], 'packages', 'p', 'test');
  const files = [join(t('head'), 'a.test.js'), join(t('head'), 'hang.test.js'), join(t('base'), 'old.test.js')];
  try {
    for (const side of ['head', 'base']) mkdirSync(t(side), { recursive: true });
    writeFileSync(files[0], "import { test } from 'node:test';\ntest('ok', () => {});\ntest('red', () => { throw new Error(`no ${import.meta.dirname}/x`); });\n");
    writeFileSync(files[1], 'setInterval(() => {}, 1000);\n');
    writeFileSync(files[2], '');
    const run = (side, file, timeout = 60_000) => runAlone(dirs, side, { pkg: 'p', pre: [], argv: [process.execPath, '--test', file] }, timeout);
    assert.deepEqual(run('head', 'test/a.test.js'), [{ key: 'test/a.test.js > red', reason: 'Error: no <tree>/packages/p/test/x' }]);
    assert.equal(run('head', 'test/hang.test.js', 500), 'did not run to its counts');
    assert.deepEqual(run('base', 'test/a.test.js'), [], 'a file the PR adds passes at the base');
    assert.equal(run('head', 'test/old.test.js'), 'test/old.test.js is not in the head tree');
    assert.equal(run('base', 'test/gone.test.js'), 'test/gone.test.js is not in the base tree');
  } finally {
    for (const f of files) unlinkSync(f);
    for (const side of ['head', 'base']) for (const d of [t(side), join(dirs[side], 'packages', 'p'), join(dirs[side], 'packages'), dirs[side]]) rmdirSync(d);
    rmdirSync(root);
  }
});
