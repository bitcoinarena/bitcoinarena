#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S NEW REDS (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and a red the PR adds
// hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This lists the failing tests of one CI run and of
// the base branch's last completed push runs that started before it, and names each failure of the run that none of those base runs has.
// Most such failures are flaky tests that passed on the base runs, so each arena-node one is run again alone (the way a red is checked by
// hand): a test that passes alone is listed as flaky, one that fails again is a new red. A new red in another package, or a failed job that
// names no test (setup, a crash, a timeout; compared by its job name), counts as a new red with no rerun. Exit 1 when there is a new red.
// No base run to compare with: a warning, exit 0.
//
//     node tools/new-reds.mjs                                  (in the CI's new-reds job: GITHUB_RUN_ID, GITHUB_BASE_REF, GITHUB_REPOSITORY)
//     GH_TOKEN=$(gh auth token) node tools/new-reds.mjs --run <run id> --base worktree-health-199 --repo <owner/name> [--no-rerun]
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NODE_PKG = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'arena-node');
const NODE_JOB = /^(node \(\d+\)|perf)$/;   // the jobs that run arena-node's test files (from packages/arena-node)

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

/** The failures of run that no base run has, each { key, job }. Each run: { jobs: [{ name, failed, tests: Set }] }. */
export function newReds(run, baseRuns) {
  const known = new Set();
  for (const b of baseRuns) for (const j of b.jobs) {
    for (const t of j.tests) known.add(t);
    if (j.failed && !j.tests.size) known.add(`job ${j.name}`);
  }
  const reds = new Map();
  for (const j of run.jobs) {
    if (!j.failed) continue;
    for (const key of j.tests.size ? j.tests : [`job ${j.name}`]) if (!known.has(key)) reds.set(key, j.name);
  }
  return [...reds].map(([key, job]) => ({ key, job })).sort((a, b) => a.key.localeCompare(b.key));
}

/** Each arena-node file of reds run once alone: a red whose test fails again is { ...red, again: true }, one that passes again: false,
 * one whose file did not finish or that is not arena-node's again: null (it counts as a new red). */
export function rerun(reds, runFile = (file) => spawnSync(process.execPath, ['../../tools/test-tmp.mjs', '--experimental-test-module-mocks', '--test',
  '--test-timeout=120000', file], { cwd: NODE_PKG, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout) {
  const failedAlone = new Map();
  return reds.map((r) => {
    const file = r.key.split(' > ')[0];
    if (!NODE_JOB.test(r.job) || file === '?' || r.key.startsWith('job ')) return { ...r, again: null };
    if (!failedAlone.has(file)) { const out = runFile(file) ?? ''; failedAlone.set(file, /ℹ fail \d+/.test(out.replace(/\x1b\[[0-9;]*m/g, "")) ? failuresOf(out) : null); }
    const alone = failedAlone.get(file);   // null: the file did not run to its counts (a crash, a hang), so the red stands
    return { ...r, again: alone ? alone.has(r.key) : null };
  });
}

async function main(argv) {
  const arg = (name, env) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : process.env[env]; };
  const runId = arg('run', 'GITHUB_RUN_ID'), base = arg('base', 'GITHUB_BASE_REF'), repo = arg('repo', 'GITHUB_REPOSITORY');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const depth = Number(arg('depth', 'NEW_REDS_DEPTH') || 10);
  if (!runId || !base || !repo || !token) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables) and GH_TOKEN or GITHUB_TOKEN');
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  const jobsOf = async (id) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed').map(async (j) => {
      const failed = j.conclusion === 'failure' || j.conclusion === 'timed_out';
      return { name: j.name, failed, tests: failed ? failuresOf(await api(`actions/jobs/${j.id}/logs`, true)) : new Set() };
    }));
  };
  const self = await api(`actions/runs/${runId}`);
  const { workflow_runs: runs } = await api(`actions/workflows/${self.workflow_id}/runs?branch=${encodeURIComponent(base)}&event=push&status=completed&per_page=50`);
  // only runs that started before this one (a base run after the PR's merge carries the PR's own reds); a cancelled run counts with the
  // jobs it finished, since merges in a row cancel most base runs before their test jobs end
  const bases = runs.filter((r) => ['success', 'failure', 'cancelled'].includes(r.conclusion) && r.created_at < self.created_at).slice(0, depth);
  const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
  if (!bases.length) { console.log(`::warning::no completed push run of ${base} to compare with`); return 0; }
  const run = { jobs: (await jobsOf(runId)).filter((j) => j.name !== 'new-reds') };
  const baseRuns = await Promise.all(bases.map(async (b) => ({ jobs: await jobsOf(b.id) })));
  const reds = argv.includes('--no-rerun') ? newReds(run, baseRuns).map((r) => ({ ...r, again: null })) : rerun(newReds(run, baseRuns));
  summary(`Compared with the last ${bases.length} completed push runs of ${base} (${bases.map((b) => b.head_sha.slice(0, 10)).join(', ')}).`);
  const flaky = reds.filter((r) => r.again === false), real = reds.filter((r) => r.again !== false);
  if (flaky.length) { summary(`${flaky.length} failure(s) no base run has that passed when run again alone (flaky):`); for (const r of flaky) summary(`- ${r.key}`); }
  if (!real.length) { summary('No new red.'); return 0; }
  summary(`${real.length} new red(s): no base run has them${real.some((r) => r.again) ? ', and the arena-node ones failed again alone' : ''}:`);
  for (const r of real) { summary(`- ${r.key}${r.again === null ? ` (${r.job}, not run again)` : ''}`); console.log(`::error::new red: ${r.key}`); }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
