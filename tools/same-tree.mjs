#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SAME TREE IS NOT TESTED TWICE (operator 12-25): a pull request's run tests the PR merged into its base, and where the merge that is then
// pushed has that very tree, the push ran every test job a second time. A pull request's run that tests every file names its tree in an
// artifact (treeRecord); one that tests only what its change can reach (tools/pr-tests.mjs) names none. A push looks among the finished runs of
// the commit its merge brought in for one that recorded the pushed tree and tested it, and names it: ci.yml then starts no test job. A pull request marked ready (ANY_TREE) stands on the finished run of its head, of any tree.
// Read rights only. Anything it cannot establish, a silent API included, leaves every job to run.
//
//     node tools/same-tree.mjs      (ci.yml's tree job, in the checkout: GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY)
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const TEST_JOBS = ['checks', 'suite', 'node', 'perf'];   // ci.yml's jobs that test
export const treeRecord = (tree) => `tested-tree-${tree}`;
const DONE = new Set(['success', 'failure']);
/** The step of `checks` that records the tree: a run of only what the change can reach skips it, and tested all the same (kanban #7569). */
export const RECORD_STEP = 'record it';
const familyOf = (job) => job.name.split(' (')[0];

/** A run's jobs (as the API lists them) as a test of its tree: { red }, or null when they are none. Every test job must have reached each of
 * its steps: one cancelled, timed out or skipped, or one that fell before its tests (the steps after it are skipped), tested nothing. A
 * "Post " step is the runner's own clean-up, skipped by a job that failed; RECORD_STEP tests nothing. */
export function verdictOf(jobs) {
  const tests = jobs.filter((j) => TEST_JOBS.includes(familyOf(j)));
  const finished = (j) => DONE.has(j.conclusion) && j.steps.every((s) => s.name.startsWith('Post ') || DONE.has(s.conclusion)
    || familyOf(j) === 'checks' && s.name === RECORD_STEP && s.conclusion === 'skipped');
  if (!TEST_JOBS.every((name) => tests.some((j) => familyOf(j) === name)) || !tests.every(finished)) return null;
  return { red: tests.some((j) => j.conclusion === 'failure') };
}

/** The newest completed pull_request run of ci.yml on the commit head that recorded tree (any tree when null) and tested it: { id, url, red },
 * or null. api(path)
 * gives the Actions API's JSON for a path under the repository. */
export async function findRun(api, head, tree) {
  const { workflow_runs: runs } = await api(`actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&status=completed&per_page=20`);
  for (const run of runs) {
    if (tree && !(await api(`actions/runs/${run.id}/artifacts?name=${treeRecord(tree)}`)).total_count) continue;
    const verdict = verdictOf((await api(`actions/runs/${run.id}/jobs?per_page=100`)).jobs);
    if (verdict) return { id: run.id, url: run.html_url, ...verdict };
  }
  return null;
}

const apiOf = (repo, token) => async (path) => {
  const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'same-tree' } });
  if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
  return r.json();
};
const gitOf = (...args) => execFileSync('git', ['rev-parse', '--verify', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Writes the run stood on to the job's outputs and says it in the summary. 1 when that run had failures, so that this run is red for the
 * same tree as it was; 0 else. */
export async function main(env, { rev = gitOf, api = apiOf(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN) } = {}) {
  const anyTree = env.ANY_TREE === 'true', tested = anyTree ? 'this head' : 'this tree';
  let found = null, why = `no finished pull request run tested ${tested}`;
  try {
    // the second parent of a merge is the pull request's head; a commit that is no merge has none
    found = await findRun(api, rev('HEAD^2'), anyTree ? null : rev('HEAD^{tree}'));
  } catch (e) { why = `it could not be looked up (${String(e.message).split('\n')[0]})`; }
  const said = found
    ? `No test job runs: ${tested} was tested by ${found.url}, ${found.red ? 'with failures, so this run is red' : 'and every test job passed'}.`
    : `Every test job runs: ${why}.`;
  if (found) appendFileSync(env.GITHUB_OUTPUT, `stands_on=${found.id}\n`);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${said}\n`);
  console.log(said);
  return found?.red ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.env).then((c) => { process.exitCode = c; });
