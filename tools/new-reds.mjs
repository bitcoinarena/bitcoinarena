#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S NEW REDS (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and a red the PR adds
// hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This lists the failing tests of one CI run and
// runs each one's file alone twice: in this tree (the PR's head) and in a checkout of the merge base. A test that fails at the head and
// passes at the base is a new red; one that fails at both is a base red; one that passes at the head alone is flaky; a file that did not
// run to its counts is unknown, and counts as a new red. The base branch's CI history is no base line (merges in a row cancel its push
// runs before their jobs end: PR #391's first run had 10 base runs and no data), only a shortcut: a failure that a completed job of the
// same name in one of its last push runs also had is a base red with no rerun. A failed job that names no test (setup, a crash, a
// timeout) is new unless such a base job failed too. The reruns stop at a time budget; the failures left are listed as not checked and
// count as new. Exit 1 when there is a new red.
//
//     node tools/new-reds.mjs --base-dir <merge base tree>      (in the CI's new-reds job: GITHUB_RUN_ID, GITHUB_BASE_REF, GITHUB_REPOSITORY)
//     GH_TOKEN=$(gh auth token) node tools/new-reds.mjs --run <run id> --base worktree-health-199 --repo <owner/name> --base-dir <dir>
//         [--only <regex>: only the failures whose key matches] [--budget-min 30] [--depth 10]
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HEAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;

/** The failing tests a node --test log names in its "failing tests:" list, each as "<file> > <test name>". */
export function failuresOf(log) {
  const out = new Set();
  let inList = false, file = null;
  for (const raw of log.split('\n')) {
    const line = raw.replace(ESC, '').replace(STAMP, '').trimEnd();
    if (/^✖ failing tests:$/.test(line)) { inList = true; continue; }
    if (!inList) continue;
    const at = /^test at (.+?):\d+:\d+$/.exec(line);
    if (at) { file = at[1]; continue; }
    const fail = /^\s*✖ (.+) \([\d.]+m?s\)$/.exec(line);
    if (fail) out.add(`${file ?? '?'} > ${fail[1]}`);
  }
  return out;
}

/** The failures of a run, each { key, job }: a failed job's tests, or `job <name>` when it names none. A job: { name, failed, tests: Set }. */
export function failuresOfRun(jobs) {
  const out = new Map();
  for (const j of jobs) if (j.failed) for (const key of j.tests.size ? j.tests : [`job ${j.name}`]) out.set(key, j.name);
  return [...out].map(([key, job]) => ({ key, job })).sort((a, b) => a.key.localeCompare(b.key));
}

/** What the base runs' completed jobs (not cancelled, not skipped) say: per job name, how many had data and the keys they failed. */
export function baseHistory(baseRuns) {
  const byJob = new Map();
  for (const run of baseRuns) for (const j of run.jobs) {
    if (!j.completed) continue;
    const h = byJob.get(j.name) ?? { runs: 0, failed: new Set() };
    h.runs++;
    for (const t of j.tests) h.failed.add(t);
    if (j.failed) h.failed.add(`job ${j.name}`);
    byJob.set(j.name, h);
  }
  return byJob;
}

/** One test's verdict from its file's two runs alone, each the Set of keys that failed, or null when the file did not run to its counts. */
export function verdict(key, head, base) {
  if (!head) return 'unknown';
  if (!head.has(key)) return 'flaky';
  if (!base) return 'unknown';
  return base.has(key) ? 'base' : 'new';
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

/** Runs one file alone in the tree at dir: the Set of keys that failed; null when it did not run to its counts; an empty Set when the
 * tree has no such file (a file the PR adds passes at the base). */
export function runAlone(dir, plan, timeout) {
  const cwd = join(dir, 'packages', plan.pkg);
  if (!existsSync(join(cwd, plan.argv.at(-1)))) return new Set();
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;   // set, a nested node --test reports to its parent runner instead of printing
  const out = spawnSync(plan.argv[0], plan.argv.slice(1), { cwd, env, encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL' }).stdout ?? '';
  return /ℹ fail \d+/.test(out.replace(ESC, '')) ? failuresOf(out) : null;
}

/** Each failure with its verdict and how it was reached. runFile(side, plan) runs one file alone at 'head' or 'base', at most once per
 * side and file, and at the base only for a file with a test that failed again at the head; prepare(side, plan) runs a plan's build
 * steps once per side and package. Plans with no build step run first: a suite job's build rewrites the dist that the checks job's
 * freshness tests read. Past the deadline a failure is 'not checked'. */
export function check(failures, history, { plan, runFile, prepare, now = Date.now, deadline = Infinity }) {
  const out = failures.map((f) => {
    if (history.get(f.job)?.failed.has(f.key)) return { ...f, verdict: 'base', how: 'base CI' };
    if (f.key.startsWith('job ')) return { ...f, verdict: 'new', how: 'no test named' };
    const p = plan(f.job, f.key.split(' > ')[0]);
    return p ? { ...f, plan: p } : { ...f, verdict: 'unknown', how: 'no package runs it' };
  });
  const ran = { head: new Map(), base: new Map() }, built = new Set();
  const alone = (side, p) => {
    const id = `${p.pkg} ${p.pre.length} ${p.argv.at(-1)}`;
    if (!ran[side].has(id)) {
      if (p.pre.length && !built.has(`${side} ${p.pkg}`)) { built.add(`${side} ${p.pkg}`); prepare(side, p); }
      ran[side].set(id, runFile(side, p));
    }
    return ran[side].get(id);
  };
  for (const f of out.filter((f) => f.plan).sort((a, b) => a.plan.pre.length - b.plan.pre.length)) {
    if (now() > deadline) { Object.assign(f, { verdict: 'not checked', how: 'over the time budget' }); continue; }
    const head = alone('head', f.plan);
    const base = head?.has(f.key) && now() <= deadline ? alone('base', f.plan) : undefined;
    f.verdict = verdict(f.key, head, base ?? null);
    f.how = !head ? 'did not finish at the head' : head.has(f.key) && base === undefined ? 'over the time budget before the base'
      : base === null ? 'did not finish at the base' : 'alone';
  }
  return out.map(({ plan: _, ...f }) => f);
}

async function main(argv) {
  const arg = (name, env) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : process.env[env]; };
  const runId = arg('run', 'GITHUB_RUN_ID'), base = arg('base', 'GITHUB_BASE_REF'), repo = arg('repo', 'GITHUB_REPOSITORY');
  const baseDir = arg('base-dir', 'NEW_REDS_BASE_DIR');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const depth = Number(arg('depth', 'NEW_REDS_DEPTH') || 10), budget = Number(arg('budget-min', 'NEW_REDS_BUDGET_MIN') || 30) * 60_000;
  if (!runId || !base || !repo || !token || !baseDir) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables), --base-dir and GH_TOKEN or GITHUB_TOKEN');
  const started = Date.now();
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  const jobsOf = async (id) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed').map(async (j) => {
      const failed = j.conclusion === 'failure' || j.conclusion === 'timed_out';
      return { name: j.name, completed: failed || j.conclusion === 'success', failed, tests: failed ? failuresOf(await api(`actions/jobs/${j.id}/logs`, true)) : new Set() };
    }));
  };
  const self = await api(`actions/runs/${runId}`);
  const { workflow_runs: runs } = await api(`actions/workflows/${self.workflow_id}/runs?branch=${encodeURIComponent(base)}&event=push&status=completed&per_page=50`);
  // only runs that started before this one: a base run after the PR's merge carries the PR's own reds
  const bases = runs.filter((r) => r.created_at < self.created_at).slice(0, depth);
  const jobs = (await jobsOf(runId)).filter((j) => j.name !== 'new-reds');
  const history = baseHistory(await Promise.all(bases.map(async (b) => ({ jobs: await jobsOf(b.id) }))));

  const dirs = { head: HEAD_DIR, base: resolve(baseDir) }, times = [];
  const only = arg('only') && new RegExp(arg('only'));
  const results = check(failuresOfRun(jobs).filter((f) => !only || only.test(f.key)), history, {
    plan: (job, file) => planFor(job, file),
    prepare: (side, p) => { for (const cmd of p.pre) spawnSync('sh', ['-c', cmd], { cwd: join(dirs[side], 'packages', p.pkg), stdio: 'ignore' }); },
    runFile: (side, p) => {
      const t0 = Date.now(), failed = runAlone(dirs[side], p, Math.max(1000, started + budget - t0)), s = (Date.now() - t0) / 1000;
      times.push(s);
      console.log(`${side} ${p.pkg} ${p.argv.at(-1)}: ${failed ? `${failed.size} failed` : 'did not finish'} (${s.toFixed(1)} s)`);
      return failed;
    },
    deadline: started + budget,
  });

  const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
  const sha = (dir) => spawnSync('git', ['rev-parse', '--short=10', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  summary(`Each failing test's file run alone at the head (${sha(dirs.head)}) and at the merge base with ${base} (${sha(dirs.base)}).`);
  summary(`Base CI history, the ${bases.length} push runs of ${base} before this run; completed jobs (a cancelled one gives no data): ${
    [...new Set(results.map((r) => r.job))].sort().map((j) => `${j} ${history.get(j)?.runs ?? 0}`).join(', ')}.`);
  if (times.length) {
    const sum = times.reduce((a, b) => a + b, 0);
    summary(`${times.length} rerun(s) in ${sum.toFixed(0)} s: ${(sum / times.length).toFixed(1)} s each on average, the longest ${Math.max(...times).toFixed(1)} s.`);
  }
  const section = (verdict, title, label) => {
    const list = results.filter((r) => r.verdict === verdict);
    if (!list.length) return;
    summary(`${list.length} ${title}:`);
    for (const r of list) { summary(`- ${r.key} (${r.job}; ${r.how})`); if (label) console.log(`::error::${label}: ${r.key}`); }
  };
  section('new', 'new red(s): failed alone at the head, passed alone at the base', 'new red');
  section('unknown', 'unknown (count as new reds)', 'unknown, counted as a new red');
  section('not checked', 'not checked (count as new reds)', 'not checked, counted as a new red');
  section('base', 'base red(s): the base fails them too');
  section('flaky', 'flaky: passed alone at the head');
  if (results.some((r) => ['new', 'unknown', 'not checked'].includes(r.verdict))) return 1;
  summary('No new red.');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
