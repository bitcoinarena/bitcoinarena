// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5404: tools/new-reds.mjs lists every failure of a PR's CI run by what failed, with what CI printed at the head, and a test's file
// run alone at the head and at the merge base. No test of one log is matched to a test of another: the merge base's CI run is shown as
// its jobs' own failures. It compares no text and never fails the run itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHistory, build, check, failuresOfRun, jobOf, main, planFor, report, runAlone, SUMMARY_BYTES, testsOf } from '../../../tools/new-reds.mjs';

const ROOT = join(import.meta.dirname, '..', '..', '..');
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
const shard = (name, out, conclusion = 'failure') => jobOf({ name, conclusion, steps: [{ name: 'npm test', conclusion }] },
  runLog(['npm test', out.split('\n'), conclusion === 'failure']));
const oneStep = (jobName, stepName, out) => jobOf({ name: jobName, conclusion: 'failure', steps: [{ name: stepName, conclusion: 'failure' }] }, runLog([stepName, out]));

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
  assert.match(text, /- base CI: node \(3\) at the merge base: failure; the base job's own failures, not matched to this test, are under "merge base CI" below/);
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
  assert.match(a.text, /- step "guard" of checks\n {2}- head CI: failed \(exit code 1\); 1 line\(s\) not the test runner's own:\n {4}```\n {4}##\[error\]new\n {4}```\n {2}- base CI: failed there too: failed \(exit code 1\); 1 line\(s\)/);
  assert.match(steps([], ['money guard']).text, /- head CI: failed \(exit code 1\); printed nothing but the test runner's own lines\n {2}- base CI: failed there too: failed \(exit code 1\); 1 line/);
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
  assert.match(judge([odd], []).text, /- head CI: failed, its lines could not be split out of the job log/);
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
  assert.equal(at([{ sha: MB, jobs: [shard('node (3)', '', 'success')] }]), 'node (3) at the merge base: success');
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

test('round 7 low: a crash marker anywhere in a long step is listed in full on its own, the first-10 and last-20 sample kept', () => {
  const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
  lines[15_000] = 'FATAL ERROR: Reached heap limit Allocation failed';
  lines[20_000] = `Segmentation fault (core dumped) ${'x'.repeat(400)}`;
  lines[29_999] = 'process exited with SIGKILL';
  const { text } = judge([oneStep('checks', 'guard', lines)], []);
  assert.match(text, /line 9\n {4}… 29970 more lines …\n {4}line 29980\n/);
  assert.match(text, new RegExp(`process exited with SIGKILL\\n {4}\`\`\`\\n {4}the 3 line\\(s\\) of them with a crash marker, each in full:\\n {4}\`\`\`\\n {4}FATAL ERROR: Reached heap limit Allocation failed\\n {4}Segmentation fault \\(core dumped\\) x{400}\\n {4}process exited with SIGKILL\\n {4}\`\`\`\\n`));
  for (const marker of ['Aborted (core dumped)', 'SIGABRT', 'JavaScript heap out of memory', 'Uncaught TypeError: x', "failureType: 'uncaughtException'"]) {
    assert.match(judge([oneStep('checks', 'guard', [marker])], []).text, /the 1 line\(s\) of them with a crash marker/, marker);
  }
  assert.doesNotMatch(judge([oneStep('checks', 'guard', ['an ordinary line'])], []).text, /crash marker/);
});

test('round 8 low: a crash marker split over two lines outside the sample lists both lines', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  Object.assign(lines, { 50: 'Segmentation', 51: 'fault (core dumped)', 70: 'JavaScript heap out of me', 71: 'mory', 98: 'FATAL' });
  assert.match(judge([oneStep('checks', 'guard', lines)], []).text,
    /the 5 line\(s\) of them with a crash marker, each in full:\n {4}```\n {4}Segmentation\n {4}fault \(core dumped\)\n {4}JavaScript heap out of me\n {4}mory\n {4}FATAL\n {4}```\n/);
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

test('round 8 low: past its byte budget an entry is named only, past even that left out, and a notice under the counts says how many', () => {
  const { out } = judge([oneStep('checks', 'small', [`FATAL ${'x'.repeat(10)}`]), oneStep('perf', 'big', [`FATAL ${'é'.repeat(1000)}`])], []);
  const full = report(out).join('\n'), counts = full.split('\n')[0];
  const at = (budget) => report(out, new Map(), budget).join('\n');
  assert.doesNotMatch(full, /budget/);
  const capped = at(3000);
  assert.ok(Buffer.byteLength(capped) < 3000, Buffer.byteLength(capped));
  assert.match(capped, /^.+\nOver this summary's budget of 3000 bytes, of 2 entries: 1 by name only, 0 left out; the job log has each in full\.\n/);
  assert.match(capped, /\n- step "small" of checks\n {2}- head CI: failed(.|\n)*FATAL x{10}\n/);
  assert.match(capped, /\n- step "big" of perf: in the job log only, over this summary's budget$/);
  assert.match(at(Buffer.byteLength(counts) + 100), /\nOver this summary's budget of \d+ bytes, of 2 entries: 0 by name only, 2 left out;/);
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

/** A test file of this package that main() runs alone at the head (and at the base when --base-dir is ROOT), removed afterwards. */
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
    code = await main([...args, '--run', '1', '--base', 'main', '--repo', 'o/r', '--base-dir', ROOT]);
  } finally {
    globalThis.fetch = saved.fetch; console.log = saved.log;
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  }
  const summary = readFileSync(summaryFile, 'utf8');
  rmSync(join(summaryFile, '..'), { recursive: true });
  return { code, fetched, summary, log: logged.join('\n') };
}
const apiJob = (id, name, conclusion, stepName = 'npm test') => ({ id, name, status: 'completed', conclusion, steps: [{ name: stepName, conclusion: conclusion === 'skipped' ? 'skipped' : conclusion }] });
const headRun = (log, more = {}) => ({
  'actions/runs/1': { workflow_id: 7 },
  'actions/runs/1/jobs?per_page=100': { jobs: [apiJob(12, 'suite (arena-installer)', 'failure'), apiJob(13, 'node (1)', 'success'), { id: 15, name: 'new-reds', status: 'in_progress', conclusion: null, steps: [] }] },
  'actions/runs/2/jobs?per_page=100': { jobs: [apiJob(22, 'suite (arena-installer)', 'failure'), apiJob(23, 'node (1)', 'failure')] },
  'actions/jobs/12/logs': runLog(['npm test', log.split('\n')]), 'actions/jobs/22/logs': runLog(['npm test', nodeOut({ 'test/old.test.mjs': red(500) }).split('\n')]),
  ...more,
});

test('the CLI exits 0, reads the base logs of the jobs that did not pass at the head, runs a failing file alone at both sides and counts the runs that started', async () => {
  const f = fixture(red(404));
  try {
    const { code, fetched, summary } = await cli(headRun(nodeOut({ [f.rel]: red(404) })));
    assert.equal(code, 0);
    assert.deepEqual(fetched.filter((p) => p.endsWith('/logs')).sort(), ['actions/jobs/12/logs', 'actions/jobs/22/logs']);
    assert.match(summary, /^2 failures at head: 0 failed alone at the head and passed alone at the base, 1 failed alone at both(.|\n)*, 1 failing steps and jobs; 0 incomplete jobs\n/);
    assert.match(summary, new RegExp(`- test ${f.rel.replaceAll('.', '\\.')} > red \\(suite \\(arena-installer\\)\\)\\n {2}- head CI: failed, 1 time:`));
    assert.match(summary, /- alone at the head: failed, 1 time:\n {4}```\n {4}test at test\/\.new-reds-\d+\/red\.mjs:4:1\n {4}✖ red/);
    assert.match(summary, /- suite \(arena-installer\): failure; its failing-tests list(.|\n)*500 !== 200/);
    assert.match(summary, /\nRun alone: 1 test file\(s\) at the head, 1 at the merge base, \d+ s in all, the longest [\d.]+ s\.\n/);
    assert.doesNotMatch(summary, FORBIDDEN);
  } finally { f.done(); }
});

test('round 6 medium: a missing base checkout is said as such, not as no CI evidence, and its run alone is neither made nor counted', async () => {
  const f = fixture(red(404));
  try {
    const { code, summary, fetched } = await cli(headRun(nodeOut({ [f.rel]: red(404) })), ['--base-dir', '/nonexistent/base']);
    assert.equal(code, 0);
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
  assert.match(summary, /\nRun alone: no test file\.\n/);
});

test('round 8 low: a 1 MiB crash line keeps the step summary under 1 MiB, the step named there and in full in the job log', async () => {
  const fatal = `FATAL ${'x'.repeat(1 << 20)}`;
  const { code, summary, log } = await cli(headRun(fatal));
  assert.equal(code, 0);
  assert.ok(Buffer.byteLength(summary) < 1 << 20, Buffer.byteLength(summary));
  assert.match(summary, new RegExp(`\\nOver this summary's budget of ${SUMMARY_BYTES} bytes, of 2 entries: 1 by name only, 0 left out; the job log has each in full\\.\\n`));
  assert.match(summary, /\n- step "npm test" of suite \(arena-installer\): in the job log only, over this summary's budget\n(.|\n)*- suite \(arena-installer\): failure; its failing-tests list(.|\n)*500 !== 200(.|\n)*\nRun alone: no test file\.\n$/);
  assert.ok(log.includes(`\n    ${fatal}\n`), 'the job log has the line in full');
  assert.doesNotMatch(log, /budget/);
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

test('a file run alone gives its tests and its own lines as printed; one past its time says it timed out and leaves no process behind', async () => {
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
