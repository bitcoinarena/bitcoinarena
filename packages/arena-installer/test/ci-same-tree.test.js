// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// operator 12-25: a push whose tree a finished pull request run already tested starts no test job (tools/same-tree.mjs). Made-up API answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORD_STEP, TEST_JOBS, findRun, main, treeRecord, verdictOf } from '../../../tools/same-tree.mjs';

const step = (name, conclusion = 'success') => ({ name, conclusion });
const job = (name, conclusion = 'success', steps = [step('dependencies'), step('npm test', conclusion), step('Post Run actions/setup-node', conclusion === 'success' ? 'success' : 'skipped')]) => ({ name, conclusion, steps });
const full = () => [job('tree', 'skipped', []), job('checks'), job('suite (arena-web)'), job('node (0)'), job('node (1)'), job('perf'), job('new-reds', 'skipped', [])];
const withJob = (name, ...args) => full().map((j) => (j.name === name ? job(name, ...args) : j));

test('a run is a test of its tree when every test job reached all its steps; with a failed test it is a red one', () => {
  assert.deepEqual(verdictOf(full()), { red: false });
  assert.deepEqual(verdictOf(withJob('node (1)', 'failure')), { red: true });
  assert.deepEqual(verdictOf(withJob('new-reds', 'failure')), { red: false }, 'the advisory job says nothing about the tree');
});

test('a run whose test jobs did not all finish tested nothing: cancelled, timed out, skipped, fallen before the tests, or a job missing', () => {
  for (const conclusion of ['cancelled', 'timed_out', 'skipped', null]) assert.equal(verdictOf(withJob('node (1)', conclusion, [])), null, `${conclusion}`);
  assert.equal(verdictOf(withJob('suite (arena-web)', 'failure', [step('dependencies', 'failure'), step('npm test', 'skipped')])), null, 'fell before its tests');
  for (const name of ['checks', 'suite (arena-web)', 'perf']) assert.equal(verdictOf(full().filter((j) => j.name !== name)), null, `no ${name}`);
});

/** The jobs of run 52126938994, a green draft round of only the files its change can reach (kanban #7569), as the API listed them. */
const SET_UP = ['Set up job', 'Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'Run actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020', 'dependencies'];
const CLEAN_UP = ['Post Run actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020', 'Post Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'Complete job'];
const listed = (name, ...steps) => job(name, 'success', [...SET_UP, ...steps, ...CLEAN_UP].map((s) => (typeof s === 'string' ? step(s) : s)));
const shortRound = () => [listed('perf', 'apps at their pins', 'speed guards (one file at a time)'),
  ...[6, 0, 5, 4, 2, 7, 1, 3].map((n) => listed(`node (${n})`, 'apps at their pins', `npm test (shard ${n} of 8)`)),
  ...['arena-client', 'orange-pill-run', 'arena-web', 'arena-installer', 'arena-protocol'].map((p) => listed(`suite (${p})`, 'apps at their pins', 'npm test')),
  listed('checks', 'the tree this run tests', step('record it', 'skipped'), 'apps at their pins', 'money guard', 'licence headers', 'page scripts fresh', 'client bundle fresh'),
  job('tree', 'skipped', []), job('new-reds', 'skipped', [])];

test('a run of only what its change can reach is a test, though it recorded no tree; with any other step skipped it is none', () => {
  assert.deepEqual(verdictOf(shortRound()), { red: false });
  for (const [at, j] of shortRound().entries()) for (const [i, s] of j.steps.entries()) {
    if (s.name.startsWith('Post ') || s.name === RECORD_STEP) continue;
    const run = shortRound();
    run[at].steps[i].conclusion = 'skipped';
    assert.equal(verdictOf(run), null, `${j.name}: ${s.name} skipped`);
  }
  const fell = shortRound().map((j) => (j.name === 'checks' ? { ...j, conclusion: 'failure', steps: j.steps.map((s, i) => (i < 3 ? s : { ...s, conclusion: i === 3 ? 'failure' : 'skipped' })) } : j));
  assert.equal(verdictOf(fell), null, 'checks fell before its tests');
  const elsewhere = shortRound();
  elsewhere[0].steps.push(step(RECORD_STEP, 'skipped'));
  assert.equal(verdictOf(elsewhere), null, 'only checks records a tree');
});

/** The API with these runs of the head H, newest first: { id: { record: the tree it recorded, jobs } }. */
function apiOfRuns(runs, asked = []) {
  return async (path) => {
    asked.push(path);
    if (path === 'actions/workflows/ci.yml/runs?head_sha=H&event=pull_request&status=completed&per_page=20') {
      return { workflow_runs: Object.keys(runs).sort((a, b) => b - a).map((id) => ({ id: Number(id), html_url: `https://github.com/o/r/actions/runs/${id}` })) };
    }
    const [, id, what] = /^actions\/runs\/(\d+)\/(artifacts|jobs)\?/.exec(path);
    return what === 'jobs' ? { jobs: runs[id].jobs } : { total_count: path.endsWith(`?name=${treeRecord(runs[id].record)}`) ? 1 : 0 };
  };
}

test('the run stood on is the newest one of the merged head that recorded this tree and finished its tests', async () => {
  const runs = { 4: { record: 'other', jobs: full() }, 3: { record: 'T', jobs: withJob('perf', 'cancelled', []) }, 2: { record: 'T', jobs: withJob('checks', 'failure') }, 1: { record: 'T', jobs: full() } };
  assert.deepEqual(await findRun(apiOfRuns(runs), 'H', 'T'), { id: 2, url: 'https://github.com/o/r/actions/runs/2', red: true });
  assert.equal(await findRun(apiOfRuns({ 4: runs[4], 3: runs[3] }), 'H', 'T'), null, 'a run of another tree and an unfinished one do not count');
});

/** main() in a checkout of a merge of H whose tree is T: its exit code, the job's outputs, the summary. */
async function cli(api, rev = (r) => ({ 'HEAD^2': 'H', 'HEAD^{tree}': 'T' })[r], more = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'same-tree-')), log = console.log;
  const env = { GITHUB_OUTPUT: join(dir, 'out'), GITHUB_STEP_SUMMARY: join(dir, 'summary'), ...more };
  writeFileSync(env.GITHUB_OUTPUT, '');
  console.log = () => {};
  try {
    const code = await main(env, { rev, api });
    return { code, output: readFileSync(env.GITHUB_OUTPUT, 'utf8'), summary: readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') };
  } finally { console.log = log; rmSync(dir, { recursive: true }); }
}

test('a push of a tested tree names the run in the job\'s output and summary, and is red when that run was', async () => {
  const green = await cli(apiOfRuns({ 7: { record: 'T', jobs: full() } }));
  assert.deepEqual([green.code, green.output], [0, 'stands_on=7\n']);
  assert.equal(green.summary, 'No test job runs: this tree was tested by https://github.com/o/r/actions/runs/7, and every test job passed.\n');
  const red = await cli(apiOfRuns({ 7: { record: 'T', jobs: withJob('node (0)', 'failure') } }));
  assert.deepEqual([red.code, red.output], [1, 'stands_on=7\n']);
  assert.match(red.summary, /with failures, so this run is red\.\n$/);
});

test('with no run to stand on, an API that fails, or a commit that is no merge, every job runs', async () => {
  for (const [api, rev, why] of [
    [apiOfRuns({}), undefined, /no finished pull request run tested this tree/],
    [async () => { throw new Error('GET x: 502'); }, undefined, /it could not be looked up \(GET x: 502\)/],
    [() => assert.fail('a commit with one parent asks nothing'), () => { throw new Error('Needed a single revision'); }, /could not be looked up \(Needed a single revision\)/],
  ]) {
    const r = await cli(api, rev);
    assert.deepEqual([r.code, r.output], [0, '']);
    assert.match(r.summary, why);
    assert.match(r.summary, /^Every test job runs: /);
  }
});

test('a pull request marked ready stands on the finished run of its head, whatever tree that run had', async () => {
  const runs = { 8: { record: 'T', jobs: withJob('perf', 'cancelled', []) }, 7: { record: 'an older base', jobs: full() } };
  const ready = await cli(apiOfRuns(runs), undefined, { ANY_TREE: 'true' });
  assert.deepEqual([ready.code, ready.output], [0, 'stands_on=7\n']);
  assert.match(ready.summary, /^No test job runs: this head was tested by /);
  assert.equal((await cli(apiOfRuns(runs), undefined, { ANY_TREE: 'false' })).output, '', 'a push asks for its own tree');

  // a draft round of only what the change can reach carries the round of the pull request marked ready, red as it was, and never a push
  const short = { 9: { record: null, jobs: shortRound() } };
  const node = short[9].jobs.find((j) => j.name === 'node (0)');
  assert.deepEqual(await cli(apiOfRuns(short), undefined, { ANY_TREE: 'true' }).then((r) => [r.code, r.output]), [0, 'stands_on=9\n']);
  assert.equal((await cli(apiOfRuns(short), undefined, { ANY_TREE: 'false' })).output, '', 'the push after it tests every file');
  node.conclusion = node.steps.find((s) => s.name.startsWith('npm test')).conclusion = 'failure';
  assert.deepEqual(await cli(apiOfRuns(short), undefined, { ANY_TREE: 'true' }).then((r) => [r.code, r.output]), [1, 'stands_on=9\n']);
});

const ci = readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8').split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
const jobs = Object.fromEntries(ci.slice(ci.indexOf('\njobs:\n') + 7).split(/\n(?= {2}[a-z][\w-]*:)/)
  .map((b) => [/^\s*([\w-]+):/.exec(b)?.[1], b]).filter(([name]) => name));

test('ci.yml: each test job waits for the lookup and runs unless it named a run, so a failed lookup runs them all', () => {
  // browser blocks nothing yet (kanban #7799), so a push carries no result of it over; the day it blocks it belongs in TEST_JOBS
  assert.deepEqual(Object.keys(jobs).filter((n) => !['tree', 'new-reds', 'browser'].includes(n)), TEST_JOBS);
  assert.match(jobs.browser, /- name: the page in a real browser\n(?: {8}.*\n)*? {8}continue-on-error: true *\n/);
  for (const name of TEST_JOBS) {
    assert.match(jobs[name], /\n {4}needs: \[tree\] *\n/, name);
    const cond = /\n {4}if: \$\{\{ (.+) \}\} *\n/.exec(jobs[name])?.[1];
    assert.ok(cond, `${name} has a condition`);
    const runs = (standsOn) => new Function('cancelled', 'needs', `return ${cond.replace(/([!=])=/g, '$1==')}`)(() => false, { tree: { outputs: { stands_on: standsOn } } });
    assert.deepEqual([runs(''), runs('7')], [true, false], name);
  }
});

test('ci.yml: a push and a pull request marked ready look, a pull request run records its tree under the name the lookup asks for, with read rights only', () => {
  assert.match(jobs.tree, /\n {4}if: github\.event_name == 'push' \|\| github\.event\.action == 'ready_for_review' *\n/);
  assert.match(jobs.tree, /ANY_TREE: \$\{\{ github\.event\.action == 'ready_for_review' \}\}\n/);
  assert.match(ci, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(jobs.tree, /run: node tools\/same-tree\.mjs/);
  assert.doesNotMatch(jobs.tree, /:\s*write\b/);
  assert.match(jobs.checks, /\n {8}id: tested\n {8}if: github\.event_name == 'pull_request' *\n {8}run: \|\n {10}tree=\$\(git rev-parse 'HEAD\^\{tree\}'\)/);
  // a run of only what the change can reach (kanban #7569) records nothing, so the push after it tests every file
  assert.match(jobs.checks, /\n {10}echo "whole=\$\(node tools\/pr-tests\.mjs whole\)" >> "\$GITHUB_OUTPUT"\n/);
  assert.equal(RECORD_STEP, 'record it');
  assert.match(jobs.checks, /- name: record it\n {8}if: steps\.tested\.outputs\.whole == 'true' *\n/);
  assert.match(jobs.checks, /upload-artifact@/);
  assert.ok(jobs.checks.includes(`name: ${treeRecord('${{ steps.tested.outputs.tree }}')}`));
});
