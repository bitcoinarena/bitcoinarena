#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S NEW REDS (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and a red the PR adds
// hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This lists the failing tests of one CI run, each
// with its reason (the error's first lines, digits, hex, temp paths and the tree's own path made alike), and runs each one's file alone:
// in this tree (the PR's head) and in a checkout of the merge base.
//   fails at both, the same reason                        base red
//   fails 3 of 3 runs at the head, passes 3 of 3 at base new red
//   fails 3 of 3 runs at the head, another reason at base changed failure (counts as a new red)
//   fails 1 or 2 of 3 runs at the head                    flaky, listed with its counts, not failing the job
//   passes its one run alone at the head                  listed as "could be order-dependent or flaky", not failing the job
//   did not finish, its build failed, or past the budget  unknown or not checked (counts as a new red)
// The only CI history read is a completed push run at the merge base itself: a failure one of its completed jobs had with the same reason
// is a base red with no rerun. An older base run never excuses a failure (the base may have fixed it since, or failed for another
// reason). A failing step whose output names no failing test (a check script, setup, a crash) is a failure of its own: a base red only
// when that job at the merge base failed at a step of that name. Exit 1 when there is a new red.
//
//     node tools/new-reds.mjs --base-dir <merge base tree>      (in the CI's new-reds job: GITHUB_RUN_ID, GITHUB_BASE_REF, GITHUB_REPOSITORY)
//     GH_TOKEN=$(gh auth token) node tools/new-reds.mjs --run <run id> --base worktree-health-199 --repo <owner/name> --base-dir <dir>
//         [--only <regex>: only the failures whose key matches] [--budget-min 30]
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HEAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALONE_TRIES = 3;   // runs alone on each side before a test that failed its first run at the head is named new or flaky
const CONFIRM_CAP = 5;   // new reds confirmed by ALONE_TRIES runs; past it the job fails anyway, so the rest are named after one run

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;

/** A failure's reason with what differs from run to run made alike: temp paths, hex ids, numbers. */
export const normalize = (text) => text.replace(/\/(?:tmp|home\/runner\/work\/_temp)\/[^\s'"`:,)]*/g, '<tmp>')
  .replace(/\b(?:0x)?[0-9a-f]{8,}\b/gi, '<hex>').replace(/\d+/g, 'N');

/** The failing tests a node --test log names in its "failing tests:" list: a Map of "<file> > <test name>" to its reason (the lines up
 * to the first stack frame, normalized). */
export function failuresOf(log) {
  const out = new Map();
  let inList = false, file = null, key = null, reason = [];
  const close = () => { if (key) out.set(key, normalize(reason.join('\n'))); key = null; };
  for (const raw of log.split('\n')) {
    const line = raw.replace(ESC, '').replace(STAMP, '').trimEnd();
    if (/^✖ failing tests:$/.test(line)) { inList = true; continue; }
    if (!inList) continue;
    const at = /^test at (.+?):\d+:\d+$/.exec(line);
    const fail = /^\s*✖ (.+) \([\d.]+m?s\)$/.exec(line);
    if (at || fail) close();
    if (at) { file = at[1]; continue; }
    if (fail) { key = `${file ?? '?'} > ${fail[1]}`; reason = []; continue; }
    if (key && /^\s+at /.test(line)) { close(); continue; }
    if (key && line.trim()) reason.push(line.trim());
  }
  close();
  return out;
}

/** The failing steps of a job log, in order, whose output names no failing test. Each failing run step ends with "Process completed with
 * exit code", so the log up to that line (after the one before) is its output; when the counts disagree, every failing step is kept. */
export function stepsWithoutTests(log, failedSteps) {
  const chunks = log.split(/^.*##\[error\]Process completed with exit code \d+\.?\s*$/m);
  if (chunks.length - 1 !== failedSteps.length) return failedSteps;
  return failedSteps.filter((_, i) => !failuresOf(chunks[i]).size);
}

/** The failures of a run, each { key, kind, job, reason }: a failed job's tests ('test'); each failing step that names no test ('step',
 * key `<job> > step "<name>"`); a failed job with no failing step at all, a timeout ('job', key `job <name>`, reason its conclusion).
 * A job: { name, failed, conclusion, tests: Map of key to reason, failedSteps: [step names], bareSteps: those that name no test }. */
export function failuresOfRun(jobs) {
  const out = new Map();
  for (const j of jobs) {
    if (!j.failed) continue;
    for (const [key, reason] of j.tests) out.set(key, { kind: 'test', job: j.name, reason });
    for (const step of j.bareSteps) out.set(`${j.name} > step "${step}"`, { kind: 'step', job: j.name, step, reason: `step "${step}" failed` });
    if (!j.tests.size && !j.bareSteps.length) out.set(`job ${j.name}`, { kind: 'job', job: j.name, reason: `(${j.conclusion})` });
  }
  return [...out].map(([key, f]) => ({ key, ...f })).sort((a, b) => a.key.localeCompare(b.key));
}

/** What the completed jobs (not cancelled, not skipped) of the push runs at the merge base say: per job name, its conclusion, failing
 * steps and the reasons of the tests it failed. A run at another commit says nothing. A run: { sha, jobs }. */
export function baseHistory(baseRuns, mergeBase) {
  const byJob = new Map();
  for (const run of baseRuns.filter((r) => r.sha === mergeBase)) for (const j of run.jobs) {
    if (j.completed && !byJob.has(j.name)) byJob.set(j.name, { conclusion: j.conclusion, failedSteps: new Set(j.failedSteps), tests: j.tests });
  }
  return byJob;
}

/** One test's verdict from its file's runs alone that finished, each a Map of the keys that failed to their reasons: the runs at the head
 * and the runs at the base (none when the head's one run passed). */
export function verdict(key, heads, bases) {
  const fails = heads.filter((h) => h.has(key)).length;
  if (!fails) return 'passes alone';
  if (bases.some((b) => b.has(key) && b.get(key) === heads[0].get(key))) return 'base';
  if (fails < heads.length) return 'flaky';
  return bases.some((b) => b.has(key)) ? 'changed' : 'new';
}

/** How a job's test file runs alone: { pkg, pre: [shell commands run first, once per tree], argv }, or null when no package runs it. The
 * node shards and perf run arena-node's test command; a suite job its package's `npm test`: the build steps first, then the test
 * command with the file in place of the globs; checks the test command of the one package that holds the file, with no build step (its
 * freshness tests read dist as committed). */
export function planFor(job, file, root = HEAD_DIR) {
  const suite = /^suite \((.+)\)$/.exec(job)?.[1];
  const holders = readdirSync(join(root, 'packages')).filter((p) => existsSync(join(root, 'packages', p, file)));
  const pkg = /^(node \(\d+\)|perf)$/.test(job) ? 'arena-node' : suite ?? (holders.length === 1 ? holders[0] : null);
  if (!pkg || file === '?') return null;
  const steps = JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8')).scripts.test.split('&&').map((s) => s.trim());
  const runner = steps.pop().split(/\s+/).filter((a) => !a.includes('*'));
  return { pkg, pre: suite ? steps : [], argv: [process.execPath, ...runner.slice(1), '--test-concurrency=1', file] };
}

/** Runs one file alone in the tree at dir: its failures as failuresOf gives them, the tree's path in them made alike; null when it did
 * not run to its counts; an empty Map when the tree has no such file (a file the PR adds passes at the base). */
export function runAlone(dir, plan, timeout) {
  const cwd = join(dir, 'packages', plan.pkg);
  if (!existsSync(join(cwd, plan.argv.at(-1)))) return new Map();
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;   // set, a nested node --test reports to its parent runner instead of printing
  const out = (spawnSync(plan.argv[0], plan.argv.slice(1), { cwd, env, encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL' })
    .stdout ?? '').replace(ESC, '').replaceAll(resolve(dir), '<tree>');
  return /ℹ fail \d+/.test(out) ? failuresOf(out) : null;
}

/** Runs a plan's build steps in the tree at dir, each bounded by timeout: null when all exit 0, else what failed. */
export function build(dir, plan, timeout) {
  for (const cmd of plan.pre) {
    const r = spawnSync('sh', ['-c', cmd], { cwd: join(dir, 'packages', plan.pkg), encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
    if (r.status !== 0) return `${cmd}: ${r.status === null ? `stopped (${r.signal})` : `exit ${r.status}`} ${(r.stderr ?? '').trim().split('\n').at(-1) ?? ''}`.trim();
  }
  return null;
}

/** Each failure with its verdict and how it was reached. history: baseHistory of the runs at the merge base. runFile(side, plan) runs one
 * file alone at 'head' or 'base' and prepare(side, plan) a plan's build steps (null, or what failed), once per side and package.
 * 1. Each file runs once at the head; the base runs it only for a test that failed there. Fails at both for the same reason: a base red.
 * Passes at the head: listed apart, not run again (more runs would only tell flaky from order-dependent, and neither fails the job).
 * 2. A test that failed at the head and is no base red runs ALONE_TRIES times at the head, then, still failing every run, up to
 * ALONE_TRIES times at the base: a test flaky at both is a base red as soon as a base run fails it the same way (CONFIRM_CAP new reds
 * confirmed at most).
 * Both run the plans with no build step first: a suite job's build rewrites the dist that the checks job's freshness tests read.
 * Past the deadline a failure is 'not checked'. */
export function check(failures, history, { plan, runFile, prepare, now = Date.now, deadline = Infinity }) {
  const out = failures.map((f) => {
    const h = history.get(f.job);
    const atBase = !h ? 'no completed run' : h.failedSteps.size ? `failed at ${[...h.failedSteps].map((s) => `"${s}"`).join(', ')}` : `(${h.conclusion})`;
    if (f.kind === 'step') {
      return h?.failedSteps.has(f.step) ? { ...f, verdict: 'base', how: 'that step failed at the merge base too' }
        : { ...f, verdict: 'new', how: `at the merge base: ${atBase}` };
    }
    if (f.kind === 'job') {
      return h && `(${h.conclusion})` === f.reason ? { ...f, verdict: 'base', how: `${f.reason} at the merge base too` }
        : { ...f, verdict: 'new', how: `at the merge base: ${atBase}` };
    }
    if (h?.tests.get(f.key) === f.reason) return { ...f, verdict: 'base', how: 'the same failure in CI at the merge base' };
    const p = plan(f.job, f.key.split(' > ')[0]);
    return p ? { ...f, plan: p, heads: [], bases: [] } : { ...f, verdict: 'unknown', how: 'no package runs it' };
  });
  const ran = new Map(), built = new Map();
  const step = (f, side, n) => {
    if (now() > deadline) return { verdict: 'not checked', how: `over the time budget before run ${n + 1} at the ${side}` };
    const p = f.plan, id = `${side} ${p.pkg} ${p.pre.length} ${p.argv.at(-1)} ${n}`, buildId = `${side} ${p.pkg}`;
    if (p.pre.length && !built.has(buildId)) built.set(buildId, prepare(side, p));
    if (built.get(buildId)) return { verdict: 'unknown', how: `the build at the ${side} failed: ${built.get(buildId)}` };
    if (!ran.has(id)) ran.set(id, runFile(side, p));
    const result = ran.get(id);
    if (!result) return { verdict: 'unknown', how: `did not finish run ${n + 1} at the ${side}` };
    (side === 'head' ? f.heads : f.bases).push(result);
    return null;
  };
  const more = (f) => {
    while (f.heads.length < ALONE_TRIES) { const stop = step(f, 'head', f.heads.length); if (stop) return stop; }
    while (f.bases.length < ALONE_TRIES && ['new', 'changed'].includes(verdict(f.key, f.heads, f.bases))) {
      const stop = step(f, 'base', f.bases.length);
      if (stop) return stop;
    }
    return null;
  };
  const settle = (f, note = '') => {
    const fails = f.heads.filter((h) => h.has(f.key)).length, runs = f.heads.length;
    f.verdict = verdict(f.key, f.heads, f.bases);
    f.reason = f.heads.find((h) => h.has(f.key))?.get(f.key) ?? f.reason;
    const flat = (r) => (r ?? '').replace(/\n/g, ' / ').slice(0, 200);
    f.how = { 'passes alone': 'passed its run alone', flaky: `failed ${fails} of ${runs} runs alone at the head`, base: 'alone',
      changed: `failed ${fails} of ${runs} runs alone at the head; at the head: ${flat(f.reason)} | at the base: ${flat(f.bases.find((b) => b.has(f.key))?.get(f.key))}`,
      new: `failed ${fails} of ${runs} runs alone at the head, passed ${f.bases.length} of ${f.bases.length} at the base` }[f.verdict] + note;
  };
  const todo = out.filter((f) => f.plan);
  let confirmed = 0;
  for (const group of [todo.filter((f) => !f.plan.pre.length), todo.filter((f) => f.plan.pre.length)]) {
    const candidates = [];
    for (const f of group) {
      const stop = step(f, 'head', 0) ?? (f.heads[0].has(f.key) ? step(f, 'base', 0) : null);
      if (stop) Object.assign(f, stop);
      else if (!f.heads[0].has(f.key) || verdict(f.key, f.heads, f.bases) === 'base') settle(f);
      else candidates.push(f);
    }
    for (const f of candidates) {
      if (confirmed >= CONFIRM_CAP) { settle(f, `; not run again: ${CONFIRM_CAP} new reds confirmed already`); continue; }
      const stop = more(f);
      if (stop) { Object.assign(f, stop); continue; }
      settle(f);
      if (COUNTS_AS_NEW.has(f.verdict)) confirmed++;
    }
  }
  return out.map(({ plan: _, heads: __, bases: ___, ...f }) => f);
}

export const COUNTS_AS_NEW = new Set(['new', 'changed', 'unknown', 'not checked']);

async function main(argv) {
  const arg = (name, env) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : process.env[env]; };
  const runId = arg('run', 'GITHUB_RUN_ID'), base = arg('base', 'GITHUB_BASE_REF'), repo = arg('repo', 'GITHUB_REPOSITORY');
  const baseDir = arg('base-dir', 'NEW_REDS_BASE_DIR');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const budget = Number(arg('budget-min', 'NEW_REDS_BUDGET_MIN') || 30) * 60_000;
  if (!runId || !base || !repo || !token || !baseDir) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables), --base-dir and GH_TOKEN or GITHUB_TOKEN');
  const started = Date.now(), deadline = started + budget, left = () => Math.max(1000, deadline - Date.now());
  const dirs = { head: HEAD_DIR, base: resolve(baseDir) };
  const sha = (dir, n = 40) => spawnSync('git', ['rev-parse', `--short=${n}`, 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  const jobsOf = async (id) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed').map(async (j) => {
      const failed = j.conclusion === 'failure' || j.conclusion === 'timed_out';
      const failedSteps = j.steps.filter((s) => s.conclusion === 'failure').map((s) => s.name);
      const log = failed ? await api(`actions/jobs/${j.id}/logs`, true) : '';
      return { name: j.name, completed: failed || j.conclusion === 'success', failed, conclusion: j.conclusion, failedSteps,
        bareSteps: stepsWithoutTests(log, failedSteps), tests: failuresOf(log) };
    }));
  };
  const self = await api(`actions/runs/${runId}`);
  const mergeBase = sha(dirs.base);
  const { workflow_runs: atBase } = await api(`actions/workflows/${self.workflow_id}/runs?head_sha=${mergeBase}&event=push&status=completed&per_page=10`);
  const jobs = (await jobsOf(runId)).filter((j) => j.name !== 'new-reds');
  const history = baseHistory(await Promise.all(atBase.map(async (b) => ({ sha: b.head_sha, jobs: await jobsOf(b.id) }))), mergeBase);

  const times = [];
  const only = arg('only') && new RegExp(arg('only'));
  const results = check(failuresOfRun(jobs).filter((f) => !only || only.test(f.key)), history, {
    plan: (job, file) => planFor(job, file),
    prepare: (side, p) => build(dirs[side], p, left()),
    runFile: (side, p) => {
      const t0 = Date.now(), failed = runAlone(dirs[side], p, left()), s = (Date.now() - t0) / 1000;
      times.push(s);
      console.log(`${side} ${p.pkg} ${p.argv.at(-1)}: ${failed ? `${failed.size} failed` : 'did not finish'} (${s.toFixed(1)} s)`);
      return failed;
    },
    deadline,
  });

  const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
  const oneLine = (reason) => (reason ?? '').split('\n')[0].slice(0, 160);
  summary(`Each failing test's file run alone at the head (${sha(dirs.head, 10)}) and at the merge base with ${base} (${mergeBase.slice(0, 10)}).`);
  summary(`CI at the merge base: ${atBase.length} completed push run(s); completed jobs among the failed ones: ${
    [...new Set(results.map((r) => r.job))].sort().map((j) => `${j} ${history.has(j) ? 'yes' : 'no'}`).join(', ')}.`);
  if (times.length) {
    const sum = times.reduce((a, b) => a + b, 0);
    summary(`${times.length} rerun(s) in ${sum.toFixed(0)} s: ${(sum / times.length).toFixed(1)} s each on average, the longest ${Math.max(...times).toFixed(1)} s.`);
  }
  const section = (verdict, title, label) => {
    const list = results.filter((r) => r.verdict === verdict);
    if (!list.length) return;
    summary(`${list.length} ${title}:`);
    for (const r of list) {
      summary(`- ${r.key} (${r.job}; ${verdict === 'changed' ? r.how : `${r.how}${r.reason && r.kind === 'test' ? `: ${oneLine(r.reason)}` : ''}`})`);
      if (label) console.log(`::error::${label}: ${r.key}`);
    }
  };
  section('new', 'new red(s): failed alone at the head, passed alone at the base', 'new red');
  section('changed', 'changed failure(s): fail at both with another reason (count as new reds)', 'changed failure, counted as a new red');
  section('unknown', 'unknown (count as new reds)', 'unknown, counted as a new red');
  section('not checked', 'not checked (count as new reds)', 'not checked, counted as a new red');
  section('base', 'base red(s): the base fails them too, with the same reason');
  section('flaky', 'flaky: failed some runs alone at the head (not failing the job)');
  section('passes alone', 'failed in the suite, passed alone once (could be order-dependent or flaky, check by hand)');
  if (results.some((r) => COUNTS_AS_NEW.has(r.verdict))) return 1;
  summary('No new red.');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
