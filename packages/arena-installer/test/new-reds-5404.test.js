// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs lists every failure of a PR's CI run by what failed, with what CI printed at the head, and a test's file
// run alone at the head and at the merge base. No test of one log is matched to a test of another: the merge base's CI run is shown as
// its jobs' own failures. It compares no text. It fails the run for a red the PR brings or one it could not judge: a test red in the
// run and green alone at the head, and a job that failed, was cancelled or timed out and named no test, included.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, build, check, failuresOfRun, jobOf, main, newReds, planFor, report, runAlone, SUMMARY_BYTES, testsOf } from '../../../tools/new-reds.mjs';

const ROOT = join(import.meta.dirname, '..', '..', '..');
/** dir as a git checkout with one commit. */
function gitTree(dir) {
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
  return dir;
}
// the merge base of the cases that name none: not ROOT, a copied tree has no .git and then no commit to compare with (kanban #7792)
const BASE = gitTree(mkdtempSync(join(tmpdir(), 'new-reds-merge-base-')));
after(() => rmSync(BASE, { recursive: true }));
const T = '2026-12-17T21:49:07.0634211Z ';
const FORBIDDEN = /no new red|\bsame\b|\bknown\b|base red|passed there|failed there too, \d/i;

const outs = new Map();
/** Real output of node --test over files { 'test/x.test.mjs': body }, one file at a time, in name order (or only the files run names);
 * once per set of files. */
function nodeOut(files, run = Object.keys(files)) {
  const id = JSON.stringify([files, run]);
  if (!outs.has(id)) outs.set(id, spawnTests(files, run));
  return outs.get(id);
}
function spawnTests(files, run) {
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-out-'));
  try {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), `import { test, describe } from 'node:test'; import assert from 'node:assert/strict';\n${body}\n`);
    }
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    return spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...[...run].sort()], { cwd: dir, env, encoding: 'utf8' }).stdout;
  } finally { rmSync(dir, { recursive: true }); }
}
/** A job's log as Actions prints it: each step [command, its output lines, whether it fails]. */
const runLog = (...steps) => steps.flatMap(([cmd, out, fails = true]) => [`##[group]Run ${cmd}`, 'shell: /usr/bin/bash -e {0}', '##[endgroup]',
  ...out, ...(fails ? ['##[error]Process completed with exit code 1.'] : [])]).map((l) => T + l).join('\n');
const URL_OF = (name) => `https://ci.example/${name}`;
const shard = (name, out, conclusion = 'failure') => jobOf({ name, conclusion, html_url: URL_OF(name), steps: [{ name: 'npm test', conclusion }] },
  runLog(['npm test', out.split('\n'), conclusion === 'failure']));
const oneStep = (jobName, stepName, out) => jobOf({ name: jobName, conclusion: 'failure', html_url: URL_OF(jobName), steps: [{ name: stepName, conclusion: 'failure' }] }, runLog([stepName, out]));

const MB = 'mergebase';
const plan = (job, file) => ({ pkg: /checks|arena-client/.test(job) ? 'arena-client' : 'arena-node', pre: job.startsWith('suite') ? ['build'] : [], argv: [file] });
/** check() over head jobs and base CI jobs, each file's run alone given per side as node output (or a ready outcome); none: passes. */
function judge(jobs, baseJobs, alone = { head: {}, base: {} }, opts = {}) {
  const ran = [];
  const runFile = (side, p, timeout) => {
    ran.push(`${side} ${p.argv[0]}`);
    const r = alone[side][p.argv[0]] ?? '';
    if (typeof r !== 'string') return typeof r === 'function' ? r(timeout) : r;
    return { state: 'ran', tests: testsOf(r), lines: [] };
  };
  const history = typeof baseJobs === 'string' ? baseJobs : baseHistory([{ sha: MB, jobs: baseJobs }], MB);
  const out = check(failuresOfRun(jobs), history, { plan, runFile, prepare: (side) => { ran.push(`${side} build`); return null; }, ...opts });
  return { out, ran, text: report(out, history).join('\n'), by: (key) => out.find((r) => r.key === key) };
}
const red = (a, b = 200) => `test('red', () => assert.equal(${a}, ${b}));`;

// runAlone starts each file through setsid(1), which only Linux has; the tool runs on the ubuntu CI runner, so these skip elsewhere
const NO_SETSID = spawnSync('setsid', ['true']).error ? 'setsid(1) is Linux-only' : false;

test('a log gives each entry of its failing-tests list with its file, its suites and its lines as printed; each test line of the tree in order', () => {
  const out = nodeOut({ 'test/a.test.mjs': `describe('outer', () => { describe('inner', () => { ${red(404)} }); test('ok', () => {}); });`, 'test/b.test.mjs': red("'deadbeef'", "'ok'") });
  const { failed, tree, unlisted } = testsOf(out.split('\n').map((l) => T + l).join('\n'));
  assert.deepEqual(failed.map((t) => [t.key, t.file]), [['test/a.test.mjs > outer > inner > red', 'test/a.test.mjs'], ['test/b.test.mjs > red', 'test/b.test.mjs']]);
  assert.match(failed[0].text, /^test at test\/a\.test\.mjs:2:\d+\n✖ red \([\d.]+ms\)\n {2}AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal:\n\n {2}404 !== 200$/);
  assert.match(failed[1].text, /'deadbeef' !== 'ok'$/, 'nothing is rewritten');
  assert.deepEqual(tree.map((t) => [t.name, t.state]), [['outer > inner > red', 'failed'], ['outer > ok', 'passed'], ['red', 'failed']]);
  const marked = testsOf(nodeOut({ 'test/a.test.mjs': "test('s', { skip: true }, () => {}); test('t', { todo: true }, () => { throw new Error('x'); }); test('u', { todo: true }, () => {});" })).tree;
  assert.deepEqual(marked.map((t) => [t.name, t.state]), [['s', 'skipped'], ['t', 'todo'], ['u', 'todo']]);
  assert.deepEqual(unlisted, [], 'a suite\'s closing line is no failure of its own');
});

test('round 6 medium: two tests of one name in two suites with equal durations keep their own suites, in order', () => {
  const out = nodeOut({ 'test/a.test.mjs': `describe('added', () => { ${red(1)} });\ndescribe('existing', () => { ${red(2)} });` })
    .replace(/✖ red \([\d.]+ms\)/g, '✖ red (1ms)');
  assert.deepEqual(testsOf(out).failed.map((t) => t.key), ['test/a.test.mjs > added > red', 'test/a.test.mjs > existing > red']);
  const { text } = judge([shard('node (3)', out)], []);
  assert.match(text, /- test test\/a\.test\.mjs > added > red \(node \(3\)\)(.|\n)*1 !== 200(.|\n)*- test test\/a\.test\.mjs > existing > red(.|\n)*2 !== 200/);
});

test('round 6 high 1: a test added in another file under a name the base has is never given the base\'s result; the base run of its file says the file is not there', () => {
  const head = nodeOut({ 'test/new.test.mjs': red(404) }), base = nodeOut({ 'test/old.mjs.test.mjs': 'test(\'red\', () => {});' });
  const { by, text, ran } = judge([shard('node (3)', head)], [shard('node (6)', base, 'success'),
    shard('node (3)', nodeOut({ 'test/old.mjs.test.mjs': 'test(\'red\', () => {});', 'test/x.test.mjs': red(500) }))],
    { head: { 'test/new.test.mjs': head }, base: { 'test/new.test.mjs': { state: 'no result', why: 'the file is not in the base' } } });
  const r = by('test/new.test.mjs > red');
  assert.deepEqual([r.alone.head.state, r.alone.base], ['failed', { state: 'no result', why: 'the file is not in the base' }]);
  assert.deepEqual(ran, ['head test/new.test.mjs', 'base test/new.test.mjs']);
  assert.match(text, /^2 failures at head: 0 failed alone at the head and passed alone at the base, 0 failed alone at both \(texts shown, compare them\), 1 failed alone at the head with no result at the base, /);
  assert.match(text, /- base CI: failed at the merge base: node \(3\); their own failures, not matched to this test, are under "merge base CI" below/);
  assert.match(text, /### merge base CI: each job's own failures, not matched to any test above\n- node \(6\): success; its log names no failing test\n- node \(3\): failure; its failing-tests list, each entry up to its first stack frame:\n {4}```\n {4}test at test\/x\.test\.mjs(.|\n)*500 !== 200/);
  assert.doesNotMatch(text, FORBIDDEN);
});

test('round 6 high 2: a tree cut before its list, a FATAL line and an old complete log in one step: the cut red is incomplete evidence, FATAL is on the step', () => {
  const cutTree = nodeOut({ 'test/new.test.mjs': red(404) }).split('\n✖ failing tests:')[0].split('\n').filter((l) => !l.startsWith('ℹ')).join('\n');
  const old = nodeOut({ 'test/old.test.mjs': red(500) });
  const j = shard('node (3)', `${cutTree}\nFATAL unexpected crash\n${old}`);
  assert.ok(j.steps[0].lines.includes('FATAL unexpected crash'));
  const { by, text, ran } = judge([j], [], { head: { 'test/old.test.mjs': old }, base: { 'test/old.test.mjs': old } });
  const u = by('? > red');
  assert.equal(u.unlisted, true);
  assert.deepEqual(u.files, ['test/old.test.mjs']);
  assert.deepEqual(ran, ['head test/old.test.mjs', 'base test/old.test.mjs'], 'the file the list names runs once for both entries');
  assert.match(text, /^3 failures at head: 0 failed alone at the head and passed alone at the base, 1 failed alone at both \(texts shown, compare them\), 0 failed alone at the head with no result at the base, 0 ambiguous: the name occurs more than once in its file run alone, 1 with the file unknown from the CI log \(1 of them incomplete evidence\), 0 with no result alone at the head, 0 did not fail alone at the head, 1 failing steps and jobs; 0 incomplete jobs$/m);
  assert.match(text, /- test \? > red \(node \(3\)\): file unknown from the CI log; incomplete evidence: a failure line of the test tree that no entry of the failing-tests list took\n {2}- head CI: failed, 1 time:\n {4}```\n {4}✖ red \([\d.]+ms\)\n {4}```/);
  assert.match(text, /- alone at the head, each file the job's failing-tests list names \(the CI log does not say which one holds this test\):\n {4}- test\/old\.test\.mjs: its failing tests: ✖ red \([\d.]+ms\)/);
  assert.match(text, /- step "npm test" of node \(3\)\n {2}- head CI: failed \(exit code 1\); names 1 failing test\(s\), listed on their own; 1 line\(s\) not the test runner's own:\n {4}```\n {4}FATAL unexpected crash/);
});

test('round 6 high 2: a FATAL line before a named failure and a file that throws before it registers tests keep every line, on the step and in its run alone', () => {
  const crash = { 'test/c.test.mjs': "console.log('FATAL startup');\nthrow new Error('new startup crash');" };
  const out = nodeOut({ ...crash, 'test/d.test.mjs': `console.log('FATAL before a named failure');\n${red(404)}` });
  const j = shard('node (3)', out);
  assert.ok(['FATAL startup', 'Error: new startup crash', 'FATAL before a named failure'].every((l) => j.steps[0].lines.includes(l)), j.steps[0].lines.join('\n'));
  assert.deepEqual(j.tests.failed.map((t) => t.key), ['test/c.test.mjs > test/c.test.mjs', 'test/d.test.mjs > red']);
  const alone = { state: 'ran', tests: testsOf(nodeOut(crash)), lines: ['FATAL startup', 'Error: new startup crash'] };
  const { text } = judge([j], [], { head: { 'test/c.test.mjs': alone }, base: { 'test/c.test.mjs': { state: 'no result', why: 'the file is not in the base' } } });
  assert.match(text, /- alone at the head: failed, 1 time:\n {4}```\n {4}test at test\/c\.test\.mjs:1:1\n {4}✖ test\/c\.test\.mjs \([\d.]+ms\)\n {4} {2}'test failed'\n {4}```\n {4}the run's 2 line\(s\) not the test runner's own:\n {4}```\n {4}FATAL startup\n {4}Error: new startup crash/);
  assert.doesNotMatch(text, /printed nothing but/);
});

test('a TAP "not ok" line and a tree line no list entry takes are entries of their own; with no file named, nothing runs alone, said so', () => {
  const { text, ran } = judge([shard('node (2)', 'not ok 3 - the tap red\n▶ s\n  ✖ cut (2ms)')], []);
  assert.deepEqual(ran, []);
  assert.match(text, /- test \? > the tap red \(node \(2\)\): file unknown from the CI log; incomplete evidence/);
  assert.match(text, /- test \? > s > cut \(node \(2\)\): file unknown(.|\n)*- alone at the head: not run: the job's failing-tests list names no file/);
  const timedOut = judge([jobOf({ name: 'node (5)', conclusion: 'timed_out', steps: [] }, `${T}  ✖ slow (9ms)`)], []);
  assert.match(timedOut.text, /1 with the file unknown from the CI log \(1 of them incomplete evidence\)(.|\n)*; 1 incomplete jobs/, 'a job that timed out keeps its tree\'s reds');
});

test('round 5 high 1: the CI text, the run alone at the head and at the base each show what they printed; the base CI run is never matched', () => {
  const head = nodeOut({ 'test/a.test.mjs': red(404) }), alone = nodeOut({ 'test/a.test.mjs': red(500) });
  const { by, text } = judge([shard('node (3)', head)], [shard('node (3)', alone)], { head: { 'test/a.test.mjs': alone }, base: { 'test/a.test.mjs': alone } });
  const r = by('test/a.test.mjs > red');
  assert.deepEqual([r.texts, r.alone.head.texts, r.alone.base.texts].map((x) => x.map((s) => /(\d+) !== 200/.exec(s)[1])), [['404'], ['500'], ['500']]);
  assert.match(text, /### failed alone at the head and at the base: compare the texts \(1\)/);
  assert.doesNotMatch(text, FORBIDDEN);
});

test('occurrences: a test listed twice is counted and both are shown; past five, the rest are counted', () => {
  const twice = nodeOut({ 'test/a.test.mjs': `${red(404)}\n${red(500)}` });
  const { text } = judge([shard('node (3)', twice)], []);
  assert.match(text, /- head CI: failed, 2 times:\n(.|\n)*404 !== 200(.|\n)*500 !== 200/);
  const many = nodeOut({ 'test/a.test.mjs': Array.from({ length: 7 }, (_, i) => red(i)).join('\n') });
  assert.match(judge([shard('node (3)', many)], []).text, /failed, 7 times:(.|\n)*\(2 more occurrence\(s\) not shown\)/);
  const fenced = judge([shard('node (3)', nodeOut({ 'test/a.test.mjs': 'test(\'red\', () => { throw new Error(\'```js\\nx\\n```\'); });' }))], []).text;
  assert.match(fenced, /\n {4}````\n(.|\n)*Error: ```js\n {4} {2}x\n {4} {2}```\n {4}````\n/, 'the fence is longer than any run of backticks');
});

test('round 5 high 3: a step\'s lines as printed at the head and at the base; a silent step says it printed only the runner\'s lines', () => {
  const G = 'checks > step "guard"';
  const steps = (head, base) => judge([oneStep('checks', 'guard', head)], [oneStep('checks', 'guard', base)]);
  const a = steps(['##[error]new'], ['##[error]old']);
  assert.deepEqual([a.by(G).lines, a.by(G).base.lines], [['##[error]new'], ['##[error]old']]);
  assert.match(a.text, /- step "guard" of checks\n {2}- head CI: failed \(exit code 1\); 1 line\(s\) not the test runner's own:\n {4}```\n {4}##\[error\]new\n {4}```\n {4}every line of the step is in its job's own log: https:\/\/ci\.example\/checks\n {2}- base CI: failed there too: failed \(exit code 1\); 1 line\(s\)(.|\n)*##\[error\]old\n {4}```\n {4}every line of the step is in its job's own log: https:\/\/ci\.example\/checks\n\n### merge base CI/);
  assert.match(steps([], ['money guard']).text, /- head CI: failed \(exit code 1\); printed nothing but the test runner's own lines\n {4}every line of the step is in its job's own log: https:\/\/ci\.example\/checks\n {2}- base CI: failed there too: failed \(exit code 1\); 1 line/);
  assert.deepEqual(a.ran, []);
  const lines = oneStep('checks', 'guard', ['##[group]details', '✔ fine (1ms)', 'ℹ tests 1', '▶ suite', '', 'real problem', '##[endgroup]', '##[error]bad']).steps[0].lines;
  assert.deepEqual(lines, ['real problem', '##[error]bad']);
  const many = steps(Array.from({ length: 50 }, (_, i) => `line ${i}`), []).text;
  assert.match(many, /line 9\n {4}… 20 more lines …\n {4}line 30\n/);
});

test('a job with two failing steps, each naming a failure, gives both with their suites, and the lines after each list on its step', () => {
  const a = nodeOut({ 'test/a.test.mjs': `describe('s', () => { ${red(1)} });` }), b = nodeOut({ 'test/b.test.mjs': `describe('t', () => { ${red(2)} });` });
  const j = jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'failure' }] },
    runLog(['a', a.split('\n')], ['b', [...b.split('\n'), 'done']]));
  assert.deepEqual(j.tests.failed.map((t) => t.key), ['test/a.test.mjs > s > red', 'test/b.test.mjs > t > red']);
  assert.deepEqual([j.tests.unlisted, j.steps.map((s) => [s.named, s.lines])], [[], [[1, []], [1, ['done']]]]);
});

test('exit lines that do not pair up with the failing steps leave each step\'s lines out, said so; a failed job with no step says what the base job did', () => {
  const odd = jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'failure' }] }, runLog(['a', ['x']]));
  assert.deepEqual(odd.steps.map((s) => s.lines), [null, null]);
  assert.match(judge([{ ...odd, url: URL_OF('checks') }], []).text, /- head CI: failed, its lines could not be split out of the job log\n {4}every line of the step is in its job's own log: https:\/\/ci\.example\/checks\n/);
  const bare = { name: 'node (6)', conclusion: 'failure', steps: [], tests: null };
  assert.equal(judge([bare], [jobOf({ name: 'node (6)', conclusion: 'success', steps: [] }, null)]).by('job node (6)').base.why, 'that job passed there');
  const skipped = judge([oneStep('checks', 'guard', ['x'])], [jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'guard', conclusion: 'skipped' }] }, null)]);
  assert.deepEqual(skipped.by('checks > step "guard"').base, { state: 'none', why: 'that step there: skipped' });
});

test('the base CI run: only a completed run at the merge base itself; a test gets that job\'s conclusion, the base job\'s failures listed apart', () => {
  const head = shard('node (3)', nodeOut({ 'test/a.test.mjs': red(404) }));
  const at = (runs) => check(failuresOfRun([head]), baseHistory(runs, MB), { plan, runFile: () => ({ state: 'ran', tests: testsOf(''), lines: [] }), prepare: () => null })[0].base.why;
  assert.equal(at([]), 'no completed CI run of node (3) at the merge base');
  assert.equal(at([{ sha: 'older', jobs: [shard('node (3)', '', 'success')] }]), 'no completed CI run of node (3) at the merge base');
  assert.equal(at([{ sha: MB, jobs: [{ ...shard('node (3)', ''), conclusion: 'cancelled' }] }]), 'no completed CI run of node (3) at the merge base');
  assert.equal(at([{ sha: MB, jobs: [shard('node (3)', '', 'success')] }]), 'no completed node shard failed at the merge base');
  // the shards of a run that tests less hold other files (kanban #7569): the failure may stand in another one there
  assert.match(at([{ sha: MB, jobs: [shard('node (3)', '', 'success'), shard('node (5)', '')] }]), /^failed at the merge base: node \(5\); their own failures/);
  // the same between the parts of one suite (kanban #7772), and a node shard is none of them
  const part = shard('suite (arena-client, 1/2)', nodeOut({ 'test/a.test.mjs': red(404) }));
  const jobs = [shard('suite (arena-client, 1/2)', '', 'success'), shard('suite (arena-client, 2/2)', ''), shard('node (5)', '')];
  assert.match(judge([part], jobs).by('test/a.test.mjs > red').base.why, /^failed at the merge base: suite \(arena-client, 2\/2\); their own failures/);
  assert.equal(judge([head], 'not read: the merge base checkout /x is missing').by('test/a.test.mjs > red').base.why, 'not read: the merge base checkout /x is missing');
});

test('round 5 medium: skipped, cancelled and timed-out jobs are listed as incomplete; the counts say so', () => {
  const { text } = judge([jobOf({ name: 'checks', conclusion: 'skipped', steps: [] }, null), jobOf({ name: 'node (5)', conclusion: 'cancelled', steps: [] }, null)],
    [jobOf({ name: 'node (5)', conclusion: 'failure', steps: [] }, null)]);
  assert.match(text, /^0 failures at head: .*; 2 incomplete jobs\n\n### incomplete jobs \(2\)\n- job checks: skipped; no completed CI run of checks at the merge base\n- job node \(5\): cancelled; that job there: failure$/);
  assert.doesNotMatch(text, FORBIDDEN);
});

test('runs alone: once per file and side; the base only after a failure alone at the head; each outcome as it came', () => {
  const out = nodeOut({ 'test/a.test.mjs': red(404), 'test/b.test.mjs': red(1), 'test/e.test.mjs': red(2) });
  const { by, ran, text } = judge([shard('node (3)', out)], [], {
    head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': red(404) }), 'test/b.test.mjs': { state: 'no result', why: 'did not run to its counts (exit 1)' }, 'test/e.test.mjs': nodeOut({ 'test/e.test.mjs': red(2, 2) }) },
    base: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': 'test(\'other\', () => { throw new Error(\'x\'); });' }) } });
  assert.deepEqual(ran, ['head test/a.test.mjs', 'base test/a.test.mjs', 'head test/b.test.mjs', 'head test/e.test.mjs']);
  assert.deepEqual(['test/a.test.mjs > red', 'test/b.test.mjs > red', 'test/e.test.mjs > red'].map((k) => [by(k).alone.head.state, by(k).alone.base.state]),
    [['failed', 'absent'], ['no result', 'not run'], ['passed', 'not run']]);
  assert.match(text, /- alone at the base: the run did not report this test; its failing tests: ✖ other \([\d.]+ms\)/);
  assert.match(text, /- alone at the base: not run: it did not fail alone at the head/);
  assert.match(text, /### no result alone at the head \(1\)(.|\n)*### did not fail alone at the head \(1\)/);
});

test('round 7 high: one name twice in a file, pass then fail at the head and fail then pass at the base, is ambiguous, each occurrence shown per side', () => {
  const twice = (bad) => nodeOut({ 'test/a.test.mjs': `for (const id of [1, 2]) test('red', () => { if (id === ${bad}) throw Error('bad'); });` });
  const { by, ran, text } = judge([shard('node (3)', twice(2))], [], { head: { 'test/a.test.mjs': twice(2) }, base: { 'test/a.test.mjs': twice(1) } });
  const r = by('test/a.test.mjs > red');
  assert.deepEqual(ran, ['head test/a.test.mjs', 'base test/a.test.mjs']);
  assert.deepEqual([r.alone.head, r.alone.base].map((o) => [o.state, o.n, o.seen.map((t) => t.state)]), [['ambiguous', 2, ['passed', 'failed']], ['ambiguous', 2, ['failed', 'passed']]]);
  assert.match(text, /^2 failures at head: 0 failed alone at the head and passed alone at the base, 0 failed alone at both \(texts shown, compare them\), 0 failed alone at the head with no result at the base, 1 ambiguous: the name occurs more than once in its file run alone, /);
  assert.match(text, /### ambiguous: the name occurs more than once in its file run alone, each occurrence shown \(1\)\n- test test\/a\.test\.mjs > red \(node \(3\)\)/);
  assert.match(text, /- alone at the head: ambiguous: the name occurs 2 times in the file; each occurrence's line, in order:\n {4}```\n {4}✔ red \([\d.]+ms\)\n {4}✖ red \([\d.]+ms\)\n {4}```\n {4}its failing-tests list names it 1 time:\n {4}```\n {4}test at test\/a\.test\.mjs:2:\d+/);
  assert.match(text, /- alone at the base: ambiguous: the name occurs 2 times in the file; each occurrence's line, in order:\n {4}```\n {4}✖ red \([\d.]+ms\)\n {4}✔ red \([\d.]+ms\)\n/);
  assert.doesNotMatch(text, FORBIDDEN);
  const baseOnly = judge([shard('node (3)', twice(2))], [], { head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': red(404) }) }, base: { 'test/a.test.mjs': twice(1) } }).text;
  assert.match(baseOnly, /, 0 failed alone at the head with no result at the base, 1 ambiguous: (.|\n)*- alone at the head: failed, 1 time:(.|\n)*- alone at the base: ambiguous: the name occurs 2 times/);
  const listOnly = nodeOut({ 'test/a.test.mjs': `${red(1)}\n${red(2)}` }).split('\n✖ failing tests:')[1];
  const listed = judge([shard('node (3)', twice(2))], [], { head: { 'test/a.test.mjs': `✖ failing tests:${listOnly}` }, base: { 'test/a.test.mjs': twice(1) } });
  assert.deepEqual([listed.by('test/a.test.mjs > red').alone.head.state, listed.by('test/a.test.mjs > red').alone.head.n], ['ambiguous', 2], 'a list naming it twice is two occurrences');
});

test('round 7 high: a skipped occurrence next to a passing one is ambiguous, never "passed"; one skipped occurrence alone is no result', () => {
  const ci = shard('node (3)', nodeOut({ 'test/a.test.mjs': red(404) }));
  const both = judge([ci], [], { head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': "test('red', { skip: true }, () => {}); test('red', () => {});" }) }, base: {} });
  assert.deepEqual([both.by('test/a.test.mjs > red').alone.head.seen.map((t) => t.state), both.ran], [['skipped', 'passed'], ['head test/a.test.mjs']]);
  assert.match(both.text, /, 1 ambiguous: the name occurs more than once in its file run alone, 0 with the file unknown from the CI log, 0 with no result alone at the head, 0 did not fail alone at the head, /);
  assert.match(both.text, /- alone at the head: ambiguous: the name occurs 2 times in the file; each occurrence's line, in order:\n {4}```\n {4}﹣ red \([\d.]+ms\) # SKIP\n {4}✔ red \([\d.]+ms\)\n {4}```\n {2}- alone at the base: not run: it did not fail alone at the head/);
  assert.doesNotMatch(both.text, /: passed$/m);
  const one = judge([ci], [], { head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': "test('red', { skip: true }, () => {});" }) }, base: {} }).text;
  assert.match(one, /, 1 with no result alone at the head, 0 did not fail alone at the head, /);
  assert.match(one, /- alone at the head: skipped: ﹣ red \([\d.]+ms\) # SKIP\n {2}- alone at the base: not run: no result alone at the head/);
});

test('round 7 medium: a test its run alone at the head does not report is no result there, and says why the base did not run', () => {
  const { by, ran, text } = judge([shard('node (3)', nodeOut({ 'test/a.test.mjs': red(404) }))], [],
    { head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': "test('other', () => {});" }) }, base: {} });
  assert.deepEqual([by('test/a.test.mjs > red').alone.head.state, ran], ['absent', ['head test/a.test.mjs']]);
  assert.match(text, /, 1 with no result alone at the head, 0 did not fail alone at the head, /);
  assert.match(text, /### no result alone at the head \(1\)\n(.|\n)*- alone at the head: the run did not report this test\n {2}- alone at the base: not run: no result alone at the head/);
});

test('round 7 low: a crash marker anywhere in a long step is listed on its own, cut at 2000 characters; the first-10 and last-20 sample kept', () => {
  const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
  lines[15_000] = 'FATAL ERROR: Reached heap limit Allocation failed';
  lines[20_000] = `Segmentation fault (core dumped) ${'x'.repeat(400)}`;
  lines[25_000] = `Aborted ${'é'.repeat(5000)}`;
  lines[29_999] = 'process exited with SIGKILL';
  const { text } = judge([oneStep('checks', 'guard', lines)], []);
  assert.match(text, /line 9\n {4}… 29970 more lines …\n {4}line 29980\n/);
  assert.match(text, new RegExp(`process exited with SIGKILL\\n {4}\`\`\`\\n {4}the 4 line\\(s\\) of them with a crash marker, each cut at 2000 characters:\\n {4}\`\`\`\\n {4}FATAL ERROR: Reached heap limit Allocation failed\\n {4}Segmentation fault \\(core dumped\\) x{400}\\n {4}Aborted é{1992}… \\(3008 more characters\\)\\n {4}process exited with SIGKILL\\n {4}\`\`\`\\n {4}every line of the step is in its job's own log: https://ci\\.example/checks\\n`));
  for (const marker of ['Aborted (core dumped)', 'SIGABRT', 'JavaScript heap out of memory', 'Uncaught TypeError: x', "failureType: 'uncaughtException'"]) {
    assert.match(judge([oneStep('checks', 'guard', [marker])], []).text, /the 1 line\(s\) of them with a crash marker/, marker);
  }
  assert.doesNotMatch(judge([oneStep('checks', 'guard', ['an ordinary line'])], []).text, /crash marker/);
});

test('round 10: past 50 crash-marker lines of a step the rest are counted, and nothing of the step is printed twice', () => {
  const some = judge([oneStep('checks', 'guard', Array.from({ length: 51 }, (_, i) => `FATAL ${i}`))], []).text;
  assert.match(some, /the 51 line\(s\) of them with a crash marker, each cut at 2000 characters:\n {4}```\n {4}FATAL 0\n(.|\n)*\n {4}FATAL 49\n {4}```\n {4}and 1 more line\(s\) with a crash marker\n {4}every line of the step is in its job's own log: /);
  assert.doesNotMatch(judge([oneStep('checks', 'guard', Array.from({ length: 50 }, (_, i) => `FATAL ${i}`))], []).text, /more line\(s\) with a crash marker/);
  const many = judge([oneStep('checks', 'guard', Array.from({ length: 150_000 }, () => 'FATAL END'))], []).text;
  assert.match(many, /the 150000 line\(s\) of them with a crash marker(.|\n)*\n {4}and 149950 more line\(s\) with a crash marker\n/);
  assert.equal(many.split('FATAL END').length - 1, 30 + 50);
});

test('round 8 low: a crash marker split over two lines outside the sample lists both lines, next to a whole marker too', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  Object.assign(lines, { 50: 'Segmentation', 51: 'fault (core dumped)', 70: 'JavaScript heap out of me', 71: 'mory', 98: 'FATAL' });
  assert.match(judge([oneStep('checks', 'guard', lines)], []).text,
    /the 5 line\(s\) of them with a crash marker, each cut at 2000 characters:\n {4}```\n {4}Segmentation\n {4}fault \(core dumped\)\n {4}JavaScript heap out of me\n {4}mory\n {4}FATAL\n {4}```\n/);
  const crashes = (...step) => /crash marker, each cut at 2000 characters:\n {4}```\n((.|\n)*?)\n {4}```/.exec(judge([oneStep('checks', 'guard', ['before', ...step, 'after'])], []).text)?.[1].split('\n').map((l) => l.trim());
  assert.deepEqual(crashes('FATAL Segmentation', 'fault'), ['FATAL Segmentation', 'fault']);
  assert.deepEqual(crashes('out of me', 'mory SIGKILL'), ['out of me', 'mory SIGKILL']);
  assert.deepEqual(crashes('it was Aborted', 'here'), ['it was Aborted'], 'a whole marker at the end of a line does not take the next line');
  assert.deepEqual(crashes('here', 'FATAL'), ['FATAL'], 'nor one at the start the line before');
});

test('round 8 high: a failure line of the tree that no list entry of its file names (a namesake another file registers, or output cut before the list) is incomplete evidence at either side', () => {
  const own = nodeOut({ 'test/a.test.mjs': red(404) });
  const namesake = nodeOut({ 'test/a.test.mjs': "import './helper.mjs';\ntest('ok', () => {});", 'test/helper.mjs': red(1, 2) }, ['test/a.test.mjs']);
  const cut = own.split('\n✖ failing tests:')[0];
  assert.match(cut, /\nℹ fail 1\n/, 'the cut output keeps its counts');
  const at = (head, base) => judge([shard('node (3)', own)], [], { head: { 'test/a.test.mjs': head }, base: { 'test/a.test.mjs': base } });
  const incomplete = (rest) => new RegExp(`incomplete evidence: a failure line of its tree that no entry of the failing-tests list names in this file:\\n {4}\`\`\`\\n {4}✖ red \\([\\d.]+ms\\)\\n {4}\`\`\`\\n {4}${rest}`);
  for (const [base, rest] of [[namesake, 'the list names: test/helper\\.mjs > red'], [cut, 'the run printed no failing-tests list']]) {
    const { by, text } = at(own, base);
    assert.equal(by('test/a.test.mjs > red').alone.base.state, 'unlisted');
    assert.match(text, /, 0 failed alone at both \(texts shown, compare them\), 1 failed alone at the head with no result at the base, /);
    assert.match(text, new RegExp(`- alone at the base: ${incomplete(rest).source}`));
  }
  const cutRun = { state: 'ran', tests: testsOf(cut), lines: ['FATAL cut short'] };
  for (const [head, rest] of [[namesake, 'the list names: test/helper\\.mjs > red'], [cutRun, "the run printed no failing-tests list\\n {4}the run's 1 line\\(s\\) not the test runner's own:\\n {4}```\\n {4}FATAL cut short\\n {4}```"]]) {
    const { by, ran, text } = at(head, own);
    assert.deepEqual([by('test/a.test.mjs > red').alone.head.state, ran], ['unlisted', ['head test/a.test.mjs']]);
    assert.match(text, /, 1 with no result alone at the head, 0 did not fail alone at the head, /);
    assert.match(text, new RegExp(`- alone at the head: ${incomplete(rest).source}\\n {2}- alone at the base: not run: no result alone at the head`));
  }
});

test('every entry renders on its own: one that throws is one line naming it and the error, every other entry and the counts kept', () => {
  const { out } = judge([shard('node (3)', nodeOut({ 'test/a.test.mjs': red(404) }))], [], { head: { 'test/a.test.mjs': nodeOut({ 'test/a.test.mjs': red(404) }) }, base: {} });
  const bad = { ...out[0], key: 'test/b.test.mjs > broken', get texts() { throw new Error('forced\nsecond line'); } };
  const unsortable = { kind: 'test', key: 'test/c.test.mjs > odd', job: 'node (3)', file: 'test/c.test.mjs', get alone() { throw new Error('no alone'); } };
  const text = report([...out, bad, unsortable]).join('\n');
  assert.match(text, /^4 failures at head: .*, 2 failed alone at the head with no result at the base, .*; 0 incomplete jobs; 1 could not be sorted\n/);
  assert.match(text, /\n- test test\/a\.test\.mjs > red \(node \(3\)\)\n {2}- head CI: failed, 1 time:/);
  assert.match(text, /\n- test test\/b\.test\.mjs > broken \(node \(3\)\): not shown, rendering it threw: forced\n/);
  assert.doesNotMatch(text, /second line/);
  assert.match(text, /\n### could not be sorted \(1\)\n- test test\/c\.test\.mjs > odd \(node \(3\)\): not shown, rendering it threw: Cannot read properties of undefined \(reading 'length'\)$/);
  assert.match(text, /\n- step "npm test" of node \(3\)\n {2}- head CI: failed/);
});

test('round 8 low: past its byte budget an entry is named only with its job\'s log linked, past even that left out, and a notice under the counts says how many', () => {
  const { out } = judge([oneStep('checks', 'small', [`FATAL ${'x'.repeat(10)}`]), oneStep('perf', 'big', Array.from({ length: 30 }, () => `FATAL ${'é'.repeat(1000)}`))], []);
  const full = report(out).join('\n'), counts = full.split('\n')[0];
  const at = (budget) => report(out, new Map(), budget).join('\n');
  assert.doesNotMatch(full, /budget/);
  const capped = at(3000);
  assert.match(capped, /^.+\nOver this summary's budget of 3000 bytes, of 2 entries: 1 by name only, with the link to its job's own log, 0 left out\.\n/);
  assert.match(capped, /\n- step "small" of checks\n {2}- head CI: failed(.|\n)*FATAL x{10}\n/);
  assert.match(capped, /\n- step "big" of perf: not shown, over this summary's budget; its job's own log: https:\/\/ci\.example\/perf$/);
  assert.match(at(Buffer.byteLength(counts) + 250), /\nOver this summary's budget of \d+ bytes, of 2 entries: 0 by name only, with the link to its job's own log, 2 left out\.\n\n### [^\n]+$/);
});

test('round 10 low: the report with its notice and its section titles is at or under its budget, whatever the budget cuts', () => {
  const steps = Array.from({ length: 40 }, (_, i) => [`step ${i}`, [`FATAL ${'é'.repeat(i * 7)}`]]);
  const job = jobOf({ name: 'checks', conclusion: 'failure', html_url: URL_OF('checks'), steps: steps.map(([name]) => ({ name, conclusion: 'failure' })) }, runLog(...steps));
  const { out } = judge([job, shard('node (3)', nodeOut({ 'test/a.test.mjs': red(404) })), jobOf({ name: 'perf', conclusion: 'cancelled', steps: [] }, null)], [shard('node (3)', nodeOut({ 'test/a.test.mjs': red(500) }))]);
  const history = baseHistory([{ sha: MB, jobs: [shard('node (3)', nodeOut({ 'test/a.test.mjs': red(500) }))] }], MB);
  const size = (budget) => Buffer.byteLength(`${report(out, history, budget).join('\n')}\n`);
  const whole = size(Infinity);
  const seen = new Set();
  for (let budget = 1500; budget <= whole + 300; budget += 13) {
    const text = report(out, history, budget).join('\n');
    assert.ok(size(budget) <= budget, `${size(budget)} bytes for a budget of ${budget}`);
    seen.add(/: (\d+) by name only/.exec(text) ? (/, 0 left out/.test(text) ? 'named' : 'dropped') : 'whole');
  }
  assert.deepEqual([...seen].sort(), ['dropped', 'named', 'whole']);
  assert.equal(size(whole + 300), whole, 'a report that fits with its notice\'s room is not cut');
});

test('runs alone: files with no build step first; each run bounded by the per-file cap or the time left, and the one that stopped it named', () => {
  const F = nodeOut({ 'test/f.test.mjs': red(1) }), A = nodeOut({ 'test/a.test.mjs': red(2) });
  const run = [shard('suite (arena-client)', F), shard('node (3)', A)];
  assert.deepEqual(judge(run, [], { head: { 'test/f.test.mjs': F, 'test/a.test.mjs': A }, base: {} }).ran,
    ['head test/a.test.mjs', 'base test/a.test.mjs', 'head build', 'head test/f.test.mjs', 'base build', 'base test/f.test.mjs']);
  const timeouts = [], hang = (timeout) => { timeouts.push(timeout); return { state: 'no result', timedOut: true }; };
  let t = 0;
  const capped = judge([shard('node (3)', A)], [], { head: { 'test/a.test.mjs': hang }, base: {} }, { now: () => t, deadline: 1_200_000, budgetMin: 20 });
  assert.equal(capped.by('test/a.test.mjs > red').alone.head.why, 'stopped by the per-file cap of 300 s');
  const late = judge([shard('node (3)', A)], [], { head: { 'test/a.test.mjs': hang }, base: {} }, { now: () => t, deadline: 100_000, budgetMin: 20 });
  assert.equal(late.by('test/a.test.mjs > red').alone.head.why, 'stopped by the time budget of 20 min');
  assert.deepEqual(timeouts, [300_000, 100_000]);
  t = 2_000_000;
  const over = judge([shard('node (3)', A)], [], { head: { 'test/a.test.mjs': A }, base: {} }, { now: () => t, deadline: 1_200_000, budgetMin: 20 });
  assert.deepEqual([over.ran, over.by('test/a.test.mjs > red').alone], [[], { head: { state: 'not run', why: 'over the time budget of 20 min' } }]);
  const broken = judge([shard('suite (arena-client)', F)], [], { head: { 'test/f.test.mjs': F }, base: {} }, { prepare: (side) => (side === 'base' ? 'node tools/bundle.js: exit 1' : null) });
  assert.equal(broken.by('test/f.test.mjs > red').alone.base.why, 'the build at the base failed: node tools/bundle.js: exit 1');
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
    let calls = 0;
    assert.equal(build(dir, { pkg: 'p', pre: ['true', 'true'] }, () => (calls++ ? 0 : 5000)), 'true: not started, over the time budget');
  } finally { rmSync(dir, { recursive: true }); }
});

/** A test file of this package that main() runs alone at the head, removed afterwards. */
function fixture(body) {
  const rel = `test/.new-reds-${process.pid}/red.mjs`, abs = join(ROOT, 'packages', 'arena-installer', rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, `${readFileSync(import.meta.filename, 'utf8').split('\n').slice(0, 2).join('\n')}\nimport { test } from 'node:test'; import assert from 'node:assert/strict';\n${body}\n`);
  return { rel, done: () => rmSync(join(abs, '..'), { recursive: true }) };
}
/** main() against a mocked Actions API: run 1 at the head, run 2 at the merge base. */
async function cli(api, args = [], env = {}) {
  const fetched = [], ok = (body) => ({ ok: true, json: async () => body, text: async () => body });
  const summaryFile = join(mkdtempSync(join(tmpdir(), 'new-reds-cli-')), 'summary.md');
  const saved = { fetch: globalThis.fetch, log: console.log, env: { ...process.env } }, logged = [];
  globalThis.fetch = async (url) => {
    const path = url.replace('https://api.github.com/repos/o/r/', '');
    fetched.push(path);
    return ok(path.startsWith('actions/workflows/7/runs?') ? { workflow_runs: [{ id: 2, head_sha: new URL(url).searchParams.get('head_sha') }] } : api[path]);
  };
  console.log = (s) => logged.push(s);
  Object.assign(process.env, { GH_TOKEN: 't', GITHUB_STEP_SUMMARY: summaryFile, ARENA_TEST_APPS: '0', ...env });
  let code;
  try {
    code = await main([...args, '--run', '1', '--base', 'main', '--repo', 'o/r', '--base-dir', BASE]);
  } finally {
    globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
  const summary = readFileSync(summaryFile, 'utf8');
  rmSync(join(summaryFile, '..'), { recursive: true });
  return { code, fetched, summary, log: logged.join('\n') };
}
/** The last line of a summary with these counts. */
const verdict = ({ fresh = 0, onlyHead = 0, late = 0, noHead = 0, green = 0, silent = 0 } = {}) => `Verdict: ${fresh + onlyHead + late + noHead + green + silent ? 'RED' : 'green'}: ${fresh} new red(s), ${onlyHead} red only at the head, ${late} not run alone for lack of time, ${noHead} with no result alone at the head, ${green} red here, green alone, ${silent} job(s) that named no test.`;
/** A merge base checkout of its own, in the temporary folder: a commit, the test wrapper, and the file rel of this package with body (none
 * when body is null). */
function baseTree(rel, body) {
  const dir = gitTree(mkdtempSync(join(tmpdir(), 'new-reds-base-'))), pkg = join(dir, 'packages', 'arena-installer');
  mkdirSync(join(pkg, rel, '..'), { recursive: true });
  mkdirSync(join(dir, 'tools'));
  for (const f of ['test-tmp.mjs', 'test-keep-alive.mjs']) writeFileSync(join(dir, 'tools', f), readFileSync(join(ROOT, 'tools', f)));
  if (body !== null) writeFileSync(join(pkg, rel), `import { test } from 'node:test'; import assert from 'node:assert/strict';\n${body}\n`);
  return dir;
}

const GATE = [
  ['(a) red alone at the head, green alone at the base', red(404), red(200), [], { fresh: 1 }],
  ['(b) red at the head, the base has no such file', red(404), null, [], { onlyHead: 1 }],
  ['(b) red at the head, the base file has no such test', red(404), "test('other', () => {});", [], { onlyHead: 1 }],
  ['(c) not run alone: the time budget is used up', red(404), red(200), ['--budget-min', '0'], { late: 1 }],
  ['(d) no result alone at the head: its run dies before its counts', "test('red', () => process.kill(process.ppid, 'SIGKILL'));", red(200), [], { noHead: 1 }],
  ['red at both', red(404), red(500), [], {}],
  ['(e) red in the run, green alone at the head', red(200), red(200), [], { green: 1 }],
];
for (const [name, head, base, args, counts] of GATE) {
  const exit = Object.keys(counts).length ? 1 : 0;
  test(`goes red by itself: ${name}: exit ${exit}`, { skip: NO_SETSID }, async () => {
    const f = fixture(head);
    try {
      const { code, summary } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), ['--base-dir', baseTree(f.rel, base), ...args]);
      assert.ok(summary.endsWith(`\n${verdict(counts)}\n`), summary);
      assert.equal(code, exit);
    } finally { f.done(); }
  });
}

test('what counts: a build that fails, a name twice in a file and a test whose file the log does not name; the step of a job that named a test does not', () => {
  const F = nodeOut({ 'test/f.test.mjs': red(404) }), ok = nodeOut({ 'test/f.test.mjs': red(200) });
  const of = (jobs, alone, opts) => newReds(judge(jobs, [], alone, opts).out);
  const none = { fresh: 0, onlyHead: 0, late: 0, noHead: 0, green: 0, silent: 0 };
  const suite = [shard('suite (arena-client)', F)], both = { head: { 'test/f.test.mjs': F }, base: { 'test/f.test.mjs': ok } };
  assert.deepEqual(of(suite, both, { prepare: (side) => (side === 'head' ? 'node tools/bundle.js: exit 1' : null) }), { ...none, noHead: 1 });
  assert.deepEqual(of(suite, both, { prepare: (side) => (side === 'base' ? 'node tools/bundle.js: exit 1' : null) }), { ...none, onlyHead: 1 });
  assert.deepEqual(of(suite, both, { prepare: (side) => (side === 'base' ? 'x: not started, over the time budget' : null) }), { ...none, late: 1 });
  const twice = (a, b) => nodeOut({ 'test/f.test.mjs': `${red(a)}\n${red(b)}` });
  assert.deepEqual(of([shard('node (0)', F)], { head: { 'test/f.test.mjs': twice(200, 404) }, base: { 'test/f.test.mjs': twice(200, 200) } }), { ...none, fresh: 1 });
  assert.deepEqual(of([shard('node (0)', F)], { head: { 'test/f.test.mjs': twice(200, 404) }, base: { 'test/f.test.mjs': twice(404, 200) } }), none);
  const nameless = { kind: 'test', file: null };
  assert.deepEqual(newReds([{ ...nameless, alone: [] }, { ...nameless, alone: [{ run: { state: 'no result', why: 'x' } }] }]), { ...none, noHead: 2 });
  assert.deepEqual(newReds([{ ...nameless, alone: [{ run: { state: 'ran' } }] }, { kind: 'step' }, { kind: 'job' }, { kind: 'incomplete' }]), none);
});

test('red here, green alone: a test red in its group and passed alone at the head counts once, the echo of its step does not', () => {
  const F = nodeOut({ 'test/f.test.mjs': red(404) }), ok = nodeOut({ 'test/f.test.mjs': red(200) });
  const of = (jobs, alone) => newReds(judge(jobs, [], alone).out);
  const run = [shard('node (2)', F)];
  assert.deepEqual(of(run, { head: { 'test/f.test.mjs': ok }, base: {} }), { fresh: 0, onlyHead: 0, late: 0, noHead: 0, green: 1, silent: 0 });
  assert.equal(of(run, { head: { 'test/f.test.mjs': nodeOut({ 'test/f.test.mjs': `${red(200)}\n${red(200)}` }) }, base: {} }).green, 1, 'a name twice, both passed');
  assert.deepEqual(of(run, { head: { 'test/f.test.mjs': F }, base: { 'test/f.test.mjs': F } }), { fresh: 0, onlyHead: 0, late: 0, noHead: 0, green: 0, silent: 0 }, 'red at both');
  const ran = (out) => ({ run: { state: 'ran', tests: testsOf(out) } }), nameless = (...alone) => newReds([{ kind: 'test', file: null, key: '? > red', alone }]).green;
  assert.deepEqual([nameless(ran(ok)), nameless(ran(ok), ran(F)), nameless(ran(nodeOut({ 'test/g.test.mjs': "test('other', () => {});" })))], [1, 0, 0]);
});

test('a job that failed, was cancelled or timed out and names no test counts once; a skipped job and a job that names one do not', () => {
  const silent = (jobs) => newReds(judge(jobs, [], { head: { 'test/f.test.mjs': nodeOut({ 'test/f.test.mjs': red(404) }) }, base: {} }).out).silent;
  const dead = (conclusion, log = null) => jobOf({ name: 'node (4)', conclusion, html_url: URL_OF('x'), steps: [{ name: 'npm test', conclusion }] }, log);
  for (const c of ['cancelled', 'timed_out']) assert.equal(silent([dead(c, runLog(['npm test', ['##[error]The operation was canceled.'], false]))]), 1, c);
  assert.equal(silent([dead('failure', runLog(['npm test', ['FATAL out of memory']]))]), 1, 'died');
  assert.equal(silent([jobOf({ name: 'perf', conclusion: 'failure', steps: [] }, '')]), 1, 'no failing step');
  assert.equal(silent([oneStep('checks', 'a', ['x']), oneStep('perf', 'b', ['y'])]), 2);
  assert.equal(silent([jobOf({ name: 'checks', conclusion: 'failure', steps: [{ name: 'a', conclusion: 'failure' }, { name: 'b', conclusion: 'failure' }] }, runLog(['a', ['x']], ['b', ['y']]))]), 1, 'two steps, one job');
  assert.equal(silent([jobOf({ name: 'node (4)', conclusion: 'skipped', steps: [] }, null)]), 0);
  assert.equal(silent([shard('node (2)', nodeOut({ 'test/f.test.mjs': red(404) }))]), 0);
});

test('the CLI is red for a job cancelled by its time limit that named no test', { skip: NO_SETSID }, async () => {
  const { code, summary } = await cli({
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(12, 'node (3)', 'cancelled')] },
    'actions/runs/2/jobs?per_page=100': { jobs: [] },
    'actions/jobs/12/logs': runLog(['npm test', ['##[error]The operation was canceled.'], false]),
  });
  assert.ok(summary.endsWith(`\n${verdict({ silent: 1 })}\n`), summary);
  assert.equal(code, 1);
});

const apiJob = (id, name, conclusion, stepName = 'npm test') => ({ id, name, status: 'completed', conclusion, html_url: `https://github.com/o/r/actions/runs/1/job/${id}`, steps: [{ name: stepName, conclusion: conclusion === 'skipped' ? 'skipped' : conclusion }] });
const headRun = (log, more = {}) => ({
  'actions/runs/1': { workflow_id: 7 },
  'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(11, 'tree', 'skipped'), apiJob(12, 'suite (arena-installer)', 'failure'), apiJob(13, 'node (1)', 'success'), { id: 15, name: 'new-reds', status: 'in_progress', conclusion: null, steps: [] }] },
  'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(22, 'suite (arena-installer)', 'failure'), apiJob(23, 'node (1)', 'failure')] },
  'actions/jobs/12/logs': runLog(['npm test', log.split('\n')]), 'actions/jobs/22/logs': runLog(['npm test', nodeOut({ 'test/old.test.mjs': red(500) }).split('\n')]),
  ...more,
});

test('the CLI exits 0 for a test red at both, reads the base logs of the jobs that did not pass at the head, runs a failing file alone at both sides and counts the runs that started', { skip: NO_SETSID }, async () => {
  const f = fixture(red(404));
  try {
    const { code, fetched, summary } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), ['--base-dir', baseTree(f.rel, red(404))]);
    assert.equal(code, 0);
    assert.deepEqual(fetched.filter((p) => p.endsWith('/logs')).sort(), ['actions/jobs/12/logs', 'actions/jobs/22/logs']);
    assert.ok(!fetched.some((p) => p.startsWith('git/commits/')), 'the push run ran the failed job: no other run is looked for');
    assert.match(summary, /^2 failures at head: 0 failed alone at the head and passed alone at the base, 1 failed alone at both(.|\n)*, 1 failing steps and jobs; 0 incomplete jobs\n/);
    assert.match(summary, new RegExp(`- test ${f.rel.replaceAll('.', '\\.')} > red \\(suite \\(arena-installer\\)\\)\\n {2}- head CI: failed, 1 time:`));
    assert.match(summary, /- alone at the head: failed, 1 time:\n {4}```\n {4}test at test\/\.new-reds-\d+\/red\.mjs:4:1\n {4}✖ red/);
    assert.match(summary, /- suite \(arena-installer\): failure; its failing-tests list(.|\n)*500 !== 200/);
    assert.match(summary, /\nRun alone: 1 test file\(s\) at the head, 1 at the merge base, \d+ s in all, the longest [\d.]+ s\.\n/);
    assert.ok(summary.endsWith(`\n${verdict()}\n`), 'failed at both does not make it red');
    assert.doesNotMatch(summary, FORBIDDEN);
  } finally { f.done(); }
});

test('of a failed node shard every shard that failed at the merge base is read: a run of fewer test files has other files in it (kanban #7569)', { skip: NO_SETSID }, async () => {
  const { fetched } = await cli(headRun('', {
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(13, 'node (1)', 'failure')] }, 'actions/jobs/13/logs': runLog(['npm test', nodeOut({ 'test/x.test.mjs': red(404) }).split('\n')]),
    'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(22, 'suite (arena-installer)', 'failure'), apiJob(23, 'node (1)', 'success'), apiJob(24, 'node (5)', 'failure'), apiJob(25, 'node (6)', 'success')] },
    'actions/jobs/23/logs': '', 'actions/jobs/24/logs': runLog(['npm test', nodeOut({ 'test/old.test.mjs': red(500) }).split('\n')]),
  }), ['--budget-min', '0']);
  assert.deepEqual(fetched.filter((p) => p.endsWith('/logs')).sort(), ['actions/jobs/13/logs', 'actions/jobs/23/logs', 'actions/jobs/24/logs']);
});

test('a merge base whose push run stood on a pull request run of its tree shows that run\'s jobs', { skip: NO_SETSID }, async () => {
  const mergeBase = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: BASE, encoding: 'utf8' }).trim();
  const { code, fetched, summary } = await cli(headRun(nodeOut({ 'test/x.test.mjs': red(404) }), {
    'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(21, 'tree', 'success'), apiJob(22, 'suite', 'skipped'), apiJob(23, 'node', 'skipped')] },
    [`git/commits/${mergeBase}`]: { tree: { sha: 'T' }, parents: [{ sha: 'B' }, { sha: 'H' }] },
    'actions/workflows/ci.yml/runs?head_sha=H&event=pull_request&status=completed&per_page=20': { workflow_runs: [{ id: 3, html_url: 'https://github.com/o/r/actions/runs/3' }] },
    'actions/runs/3/artifacts?name=tested-tree-T': { total_count: 1 },
    'actions/runs/3/jobs?per_page=100': { jobs: [apiJob(31, 'checks', 'success'), apiJob(32, 'suite (arena-installer)', 'failure'), apiJob(33, 'node (1)', 'success'), apiJob(34, 'perf', 'success')] },
    'actions/jobs/32/logs': runLog(['npm test', nodeOut({ 'test/old.test.mjs': red(500) }).split('\n')]),
  }), ['--budget-min', '0']);
  assert.equal(code, 1, 'with no time the red of the stood-on run is not run alone');
  assert.ok(summary.endsWith(`\n${verdict({ late: 1 })}\n`));
  assert.ok(fetched.includes('actions/jobs/32/logs'));
  assert.match(summary, /- suite \(arena-installer\): failure; its failing-tests list(.|\n)*500 !== 200/);
  assert.match(summary, /1 completed push run\(s\) of this workflow there, and the pull request run of its tree https:\/\/github\.com\/o\/r\/actions\/runs\/3\./);
});

test('round 6 medium: a missing base checkout is said as such, not as no CI evidence, and its run alone is neither made nor counted', { skip: NO_SETSID }, async () => {
  const f = fixture(red(404));
  try {
    const { code, summary, fetched } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), ['--base-dir', '/nonexistent/base']);
    assert.equal(code, 1);
    assert.ok(summary.endsWith(`\n${verdict({ onlyHead: 1 }).slice(0, -1)}; no merge base to compare with: the merge base checkout /nonexistent/base is missing.\n`));
    assert.ok(!fetched.some((p) => p.startsWith('actions/workflows/')), 'no merge base commit, no base CI run asked for');
    assert.match(summary, /- base CI: not read: the merge base checkout \/nonexistent\/base is missing/);
    assert.match(summary, /- alone at the base: not run: the merge base checkout \/nonexistent\/base is missing/);
    assert.match(summary, /merge base with main unknown \(the merge base checkout \/nonexistent\/base is missing\): its CI run not read\.\nRun alone: 1 test file\(s\) at the head, 0 at the merge base/);
  } finally { f.done(); }
});

test('round 6 medium: a run alone that cannot start (no setsid) is "not run", and the footer counts no run', async () => {
  const f = fixture(red(404)), bin = mkdtempSync(join(tmpdir(), 'new-reds-bin-'));
  try {
    symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
    const { summary } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), [], { PATH: bin });
    assert.match(summary, /- alone at the head: not run: could not start in \/.+\/packages\/arena-installer: spawnSync setsid ENOENT/);
    assert.match(summary, /\nRun alone: no test file\.\n1 run\(s\) alone could not start, not counted above\.\n/);
  } finally { f.done(); rmSync(bin, { recursive: true }); }
});

test('the CLI with no time budget runs nothing alone and says how many tests that left; with only skipped needs it claims no run', async () => {
  const f = fixture(red(404));
  try {
    const { summary } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), ['--budget-min', '0']);
    assert.match(summary, /\nRun alone: no test file\.\n1 test\(s\) not run alone at one side or both: over the time budget of 0 min\.\n/);
  } finally { f.done(); }
  const { code, summary } = await cli({
    'actions/runs/1': { workflow_id: 7 },
    'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(11, 'checks', 'skipped'), apiJob(12, 'node (3)', 'success')] },
    'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(21, 'checks', 'success')] },
  });
  assert.equal(code, 0);
  assert.match(summary, /^0 failures at head: .*; 1 incomplete jobs\n\n### incomplete jobs \(1\)\n- job checks: skipped; that job there: success\n/);
  assert.match(summary, /\nRun alone: no test file\.\nNo failed test in the logs of this run: nothing was run alone\.\n/);
  assert.ok(summary.endsWith(`\n${verdict()}\n`));
});

/** The tool as CI runs it, a process of its own with its stdout a pipe, against a mocked Actions API: its exit code, all it printed, and
 * the step summary it wrote. */
async function piped(api) {
  const dir = mkdtempSync(join(tmpdir(), 'new-reds-piped-'));
  try {
    writeFileSync(join(dir, 'api.json'), JSON.stringify(api));
    writeFileSync(join(dir, 'mock.mjs'), `import { readFileSync } from 'node:fs';
const api = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'api.json'))}, 'utf8'));
globalThis.fetch = async (url) => {
  const path = url.replace('https://api.github.com/repos/o/r/', '');
  const body = path.startsWith('actions/workflows/7/runs?') ? { workflow_runs: [{ id: 2, head_sha: new URL(url).searchParams.get('head_sha') }] } : api[path];
  return { ok: body !== undefined, status: 404, json: async () => body, text: async () => body };
};
`);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const child = spawn(process.execPath, ['--import', join(dir, 'mock.mjs'), join(ROOT, 'tools', 'new-reds.mjs'), '--run', '1', '--base', 'main', '--repo', 'o/r', '--base-dir', BASE],
      { env: { ...env, GH_TOKEN: 't', GITHUB_STEP_SUMMARY: join(dir, 'summary.md') }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    const code = await new Promise((done) => child.on('close', done));
    let summary = null;
    try { summary = readFileSync(join(dir, 'summary.md'), 'utf8'); } catch { /* the tool wrote none */ }
    return { code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), summary };
  } finally { rmSync(dir, { recursive: true }); }
}
/** A head run of one failed job, its steps [name, lines] all failing, and what else the API gives. */
const stepsRun = (steps, more = {}) => ({
  'actions/runs/1': { workflow_id: 7 },
  'actions/runs/1/jobs?per_page=100': { jobs: [{ ...apiJob(12, 'checks', 'failure'), steps: steps.map(([name]) => ({ name, conclusion: 'failure' })) }, ...(more.jobs ?? [])] },
  'actions/runs/2/jobs?per_page=100': { jobs: [] },
  'actions/jobs/12/logs': runLog(...steps), ...more.logs,
});
const FOOT = /\nThis job is red when [^\n]+\nRun alone: no test file\.\nNo failed test in the logs of this run: nothing was run alone\.\nVerdict: RED: [^\n]+, 0 red here, green alone, [1-9]\d* job\(s\) that named no test\.\n$/;
const JOB_LOG = "\n    every line of the step is in its job's own log: https://github.com/o/r/actions/runs/1/job/12\n";

test('round 10 high: 150,000 crash lines in one step next to another failed job print the whole report to a piped stdout, the step\'s lines sampled and counted', async () => {
  const { code, stdout, stderr, summary } = await piped(stepsRun([['guard', Array.from({ length: 150_000 }, () => 'FATAL END')]],
    { jobs: [apiJob(14, 'perf', 'failure', 'bench')], logs: { 'actions/jobs/14/logs': runLog(['bench', ['slower than the limit']]) } }));
  assert.deepEqual([code, stderr], [1, '']);
  assert.match(stdout, /^2 failures at head: .*, 2 failing steps and jobs; 0 incomplete jobs\n/);
  assert.match(stdout, /\n- step "guard" of checks\n {2}- head CI: failed \(exit code 1\); 150000 line\(s\) not the test runner's own:\n(.|\n)*\n {4}the 150000 line\(s\) of them with a crash marker, each cut at 2000 characters:\n(.|\n)*\n {4}and 149950 more line\(s\) with a crash marker\n/);
  assert.ok(stdout.includes(JOB_LOG));
  assert.match(stdout, /\n- step "bench" of perf\n {2}- head CI: failed \(exit code 1\); 1 line\(s\) not the test runner's own:\n {4}```\n {4}slower than the limit\n {4}```\n {4}every line of the step is in its job's own log: https:\/\/github\.com\/o\/r\/actions\/runs\/1\/job\/14\n/);
  assert.match(stdout, FOOT);
  assert.equal(summary, stdout, 'the step summary is the report printed');
});

test('round 10 high: a crash line of about 1 MB, multibyte, is cut at 2000 characters with its job\'s log linked, and a piped stdout has the report through to its footer', async () => {
  for (const size of [998_500, 1_050_000]) {
    const { code, stdout, summary } = await piped(stepsRun([['guard', [`FATAL ${'é'.repeat((size - 6) / 2)}`, 'the end marker']]]));
    assert.equal(code, 1);
    assert.ok(stdout.includes(`\n    FATAL ${'é'.repeat(294)}… (${(size - 6) / 2 - 294} more characters)\n    the end marker\n`), `${size}: the line in the sample`);
    assert.ok(stdout.includes(`each cut at 2000 characters:\n    \`\`\`\n    FATAL ${'é'.repeat(1994)}… (${(size - 6) / 2 - 1994} more characters)\n    \`\`\`${JOB_LOG}`), `${size}: the crash line`);
    assert.match(stdout, FOOT);
    assert.equal(summary, stdout);
    assert.doesNotMatch(stdout, /budget|in full/);
  }
});

test('round 10 low: 3,000 failing steps keep the summary, its footer included, at or under its byte limit, and the notice counts every entry not shown', async () => {
  const steps = Array.from({ length: 3000 }, (_, i) => [`step ${i} ${'n'.repeat(i < 2500 ? 300 : 0)}`, [`FATAL ${'é'.repeat(250 + (i % 50))}`, `more ${'é'.repeat(290)}`]]);
  const { code, stdout, summary } = await piped(stepsRun(steps));
  assert.equal(code, 1);
  const size = Buffer.byteLength(summary), [, named, dropped] = /\nOver this summary's budget of \d+ bytes, of 3000 entries: (\d+) by name only, with the link to its job's own log, (\d+) left out\.\n/.exec(summary).map(Number);
  assert.ok(size <= SUMMARY_BYTES && size > SUMMARY_BYTES - 150, `${size} bytes`);
  assert.ok(dropped > 1000, `${dropped} left out`);
  assert.equal(summary.split('\n  - head CI: failed').length - 1 + named + dropped, 3000);
  assert.equal(summary.split(": not shown, over this summary's budget; its job's own log: https://github.com/o/r/actions/runs/1/job/12\n").length - 1, named);
  assert.match(summary, /\n### failing steps and jobs, next to the merge base's CI run \(3000\)\n- step "step 0 n{300}" of checks\n/);
  assert.match(summary, FOOT);
  assert.equal(summary, stdout);
});

test('round 10: the tool exits by its exit code once its output is written: 2 with the error on stderr when the API fails', async () => {
  const { code, stdout, stderr, summary } = await piped({});
  assert.deepEqual([code, stdout, stderr, summary], [2, '', 'GET actions/runs/1: 404\n', 'Verdict: RED: new-reds could not judge this run: GET actions/runs/1: 404\n']);
});

// operator 12-25: not on a draft; a run that stood on another has no test job, so new-reds asks whether that one had failures
test('cost: the job runs only when a job it needs did not succeed, a cancelled or skipped one included, never on a draft; its red fails the run and stops no other job', () => {
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const block = yml.slice(yml.indexOf('\n  new-reds:'));
  const cond = /\n {4}if: \$\{\{ (.+) \}\}/.exec(block)[1], needs = /\n {4}needs: \[(.+)\]/.exec(block)[1].split(', ');
  assert.doesNotMatch(block, /continue-on-error/);
  assert.match(cond, /^!cancelled\(\) && /, 'not in a run a newer push cancelled');
  assert.equal(yml.match(/fail-fast: false/g)?.length, yml.match(/\n {6}matrix:/g)?.length, 'no job is cancelled by another one\'s failure');
  assert.doesNotMatch(yml, /\n {4}needs: [^\n]*new-reds/, 'no job waits for it');
  const runs = (results, { draft = false, standsOn = '' } = {}) => new Function('cancelled', 'github', 'needs', `return ${cond.replace(/([!=])=/g, '$1==')}`)(
    () => false, { event_name: 'pull_request', event: { pull_request: { draft } } },
    Object.fromEntries(needs.map((n) => [n, { result: results[n] ?? 'success', outputs: { stands_on: standsOn } }])));
  const tests = needs.filter((n) => n !== 'tree');
  assert.deepEqual(tests, ['checks', 'suite', 'node', 'perf']);
  assert.equal(runs({}), false);
  for (const n of tests) for (const r of ['failure', 'cancelled', 'skipped']) assert.equal(runs({ [n]: r }), true, `${n} ${r}`);
  assert.equal(runs({ node: 'failure' }, { draft: true }), false, 'a draft');
  const skipped = Object.fromEntries(tests.map((n) => [n, 'skipped']));
  assert.equal(runs(skipped, { standsOn: '7' }), false, 'stood on a run that passed');
  assert.equal(runs({ ...skipped, tree: 'failure' }, { standsOn: '7' }), true, 'stood on a run with failures');
  assert.equal(runs({ tree: 'failure' }), false, 'the lookup failed and every test passed');
  assert.match(block, /STOOD_ON: \$\{\{ needs\.tree\.outputs\.stands_on \}\}\n/);
  assert.match(block, /new-reds\.mjs --base-dir "\$RUNNER_TEMP\/base" --run "\$\{STOOD_ON:-\$GITHUB_RUN_ID\}"\n/);
});

test('a file runs as its job runs it: arena-node\'s command for the shards, a suite\'s build first, checks in the package that holds it', () => {
  const node = planFor('node (3)', 'test/x.test.js');
  assert.equal(node.pkg, 'arena-node');
  assert.deepEqual(node.argv.slice(1), ['../../tools/test-tmp.mjs', '--experimental-test-module-mocks', '--test', '--test-timeout=120000', '--test-concurrency=1', 'test/x.test.js']);
  assert.deepEqual(planFor('suite (arena-client)', 'test/nip04-stranger.test.js').pre, ['node tools/bundle.js', 'node tools/bundle-curve.js']);
  assert.deepEqual(planFor('suite (arena-client, 2/2)', 'test/nip04-stranger.test.js'), planFor('suite (arena-client)', 'test/nip04-stranger.test.js'));
  assert.deepEqual(planFor('checks', 'test/bundle-fresh.test.js'), { ...planFor('suite (arena-client)', 'test/bundle-fresh.test.js'), pre: [] });
  assert.equal(planFor('checks', 'test/dist-fresh.test.mjs').pkg, 'arena-web');
  assert.equal(planFor('checks', 'test/no-such.test.js'), null);
});

test('the PR\'s build steps and tests run without the job\'s token', () => {
  const root = mkdtempSync(join(tmpdir(), 'new-reds-'));
  try {
    mkdirSync(join(root, 'packages', 'p'), { recursive: true });
    const tool = new URL('../../../tools/new-reds.mjs', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { build } = await import(${JSON.stringify(tool)}); console.log(build(${JSON.stringify(root)}, { pkg: 'p', pre: ['test -z "$GITHUB_TOKEN$GH_TOKEN"'] }, () => 60_000));`],
    { env: { ...process.env, GITHUB_TOKEN: 'x', GH_TOKEN: 'y' }, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'null', r.stderr);
  } finally { rmSync(root, { recursive: true }); }
});

test('a file run alone gives its tests and its own lines as printed; one past its time says it timed out and leaves no process behind', { skip: NO_SETSID }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'new-reds-'));
  const t = join(root, 'packages', 'p', 'test');
  try {
    mkdirSync(t, { recursive: true });
    writeFileSync(join(t, 'a.test.js'), "import { test } from 'node:test';\nconsole.log('FATAL said by the file');\ntest('ok', () => {});\ntest('red', () => { throw new Error(`no ${import.meta.dirname}/x`); });\n");
    writeFileSync(join(t, 'hang.test.js'), `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'pid'))}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    const run = (file, timeout = 60_000) => runAlone(root, { pkg: 'p', pre: [], argv: [process.execPath, '--test', file] }, timeout);
    const a = run('test/a.test.js');
    assert.equal(a.state, 'ran');
    assert.deepEqual(a.tests.failed.map((x) => [x.key, x.text.split('\n').at(-1)]), [['test/a.test.js > red', `  Error: no ${t}/x`]]);
    assert.deepEqual([a.tests.tree.map((x) => [x.name, x.state]), a.lines], [[['ok', 'passed'], ['red', 'failed']], ['FATAL said by the file']]);
    assert.deepEqual(run('test/hang.test.js', 2000), { state: 'no result', timedOut: true });
    const pid = Number(readFileSync(join(root, 'pid'), 'utf8'));
    const alive = () => { try { const st = readFileSync(`/proc/${pid}/stat`, 'utf8'); return st[st.lastIndexOf(')') + 2] !== 'Z'; } catch { return false; } };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(!alive(), 'the test file\'s own process is gone too');
    assert.deepEqual(runAlone(root, { pkg: 'p', pre: [], argv: [process.execPath, '-e', 'process.exit(3)'] }, 60_000), { state: 'no result', why: 'did not run to its counts (exit 3)' });
    assert.equal(runAlone(root, { pkg: 'gone', pre: [], argv: [process.execPath, '--test'] }, 60_000).state, 'not run');
  } finally { rmSync(root, { recursive: true }); }
});
