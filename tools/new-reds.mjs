#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S NEW REDS (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and a red the PR adds
// hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This sorts the failures of one CI run into new
// reds, uncertain ones and base reds. It is advisory: it exits 0 whatever it finds, and the job summary leads with "new reds found: N" or
// "no new red found", then lists each group.
//   A failing test: its file runs alone in this tree (the PR's head) and in a checkout of the merge base, its reason the error's first lines
//   with only volatile fields made alike (temp paths, times, durations, ports, pids, hex ids):
//     fails at both, the same reason                                     base red
//     fails 3 of 3 runs at the head, passes every run at the base       new red
//     fails 3 of 3 runs at the head, another reason at the base         new red (changed failure)
//     passes its run alone, fails some runs, fails at the base only on a later run, past the confirmation cap, its build failed, did not
//     finish, or past the time budget                                    uncertain
//   A failing step whose output names no failing test (a check script, a build, a crash): its lines against that step in the merge base's
//   CI run. All printed there too: base red. Lines the base did not print, or the base passed that step: new red. No such run: uncertain.
//   A job that timed out or was cancelled: incomplete (uncertain), next to whatever failures it named.
// The only CI history read is a completed push run at the merge base itself: an older base run never excuses a failure.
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
const CONFIRM_CAP = 5;   // new reds confirmed by ALONE_TRIES runs; the rest are listed as unconfirmed after one run per side
const INCOMPLETE = new Set(['cancelled', 'timed_out']);

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;
const EXIT = /^.*##\[error\]Process completed with exit code \d+\.?\r?$/m;

/** A failure's text with what differs from run to run made alike; the values an assertion compares stay. */
export const normalize = (text) => text
  .replace(/\/(?:tmp|home\/runner\/work\/_temp)\/[^\s'"`:,)]*/g, '<tmp>')
  .replace(/\b\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d:?\d\d)?/g, '<time>')
  .replace(/\b\d\d:\d\d:\d\d(?:\.\d+)?\b/g, '<time>')
  .replace(/\b1[6-9]\d{11}\b/g, '<time>')
  .replace(/\b\d+(?:\.\d+)?(?=\s?(?:ms|s|sec|seconds?|milliseconds?|min|minutes?)\b)/g, '<n>')
  .replace(/\b(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+/g, '$1:<port>')
  .replace(/\b(port|pid)\b[\s:=]*\d+/gi, (_, w) => `${w} <${w.toLowerCase()}>`)
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
  .replace(/\b(?:0x[0-9a-f]+|(?=[0-9a-f]*[a-f])[0-9a-f]{8,})\b/gi, '<hex>');

/** Every failing test a node --test log names in its "failing tests:" list, in order, each { key: "<file> > <suites> > <name>", reason: the
 * lines up to the first stack frame, normalized }. The suites come from the log's tree above the list, where the same "✖ <name>
 * (<duration>)" line sits under its "▶ <suite>" lines. */
export function failuresOf(log) {
  const out = [], suites = new Map(), open = [];
  let inList = false, file = null, cur = null;
  const close = () => { if (cur) out.push({ key: cur.key, reason: normalize(cur.reason.join('\n')) }); cur = null; };
  for (const raw of log.split('\n')) {
    const line = raw.replace(ESC, '').replace(STAMP, '').trimEnd();
    if (/^✖ failing tests:$/.test(line)) { inList = true; continue; }
    if (!inList) {
      const node = /^(\s*)([▶✖]) (.+)$/.exec(line);
      if (!node) continue;
      while (open.length && open.at(-1).indent >= node[1].length) open.pop();
      if (node[2] === '▶') open.push({ indent: node[1].length, name: node[3] });
      else suites.set(node[3], open.map((s) => s.name));
      continue;
    }
    const at = /^test at (.+?):\d+:\d+$/.exec(line);
    const fail = /^\s*✖ ((.+) \([\d.]+m?s\))$/.exec(line);
    if (at || fail) close();
    if (at) { file = at[1]; continue; }
    if (fail) { cur = { key: [file ?? '?', ...(suites.get(fail[1]) ?? []), fail[2]].join(' > '), reason: [] }; continue; }
    if (cur && /^\s+at /.test(line)) { close(); continue; }
    if (cur && line.trim()) cur.reason.push(line.trim());
  }
  close();
  return out;
}

/** One failing step's part of a job log, read once: the tests its output names, and its lines (normalized, without passing tests, node's
 * counts, stack frames or the runner's own lines). The output starts after the step's "Run" header. */
export function stepOutput(part) {
  const lines = part.split('\n').map((l) => l.replace(ESC, '').replace(STAMP, '').trimEnd());
  const run = lines.findLastIndex((l) => l.startsWith('##[group]Run '));
  const end = run < 0 ? -1 : lines.indexOf('##[endgroup]', run);
  const own = lines.slice(end < 0 ? run + 1 : end + 1);
  return { tests: failuresOf(own.join('\n')), lines: [...new Set(own.map((l) => l.trim()).filter((l) => l && !/^(✔|ℹ|▶|##\[|at )/.test(l)).map(normalize))] };
}

/** A job of a run from the API ({ name, conclusion, steps: [{ name, conclusion }] }) and its log (null when not fetched): each step, a
 * failing one with stepOutput of its part of the log (each failing step's part ends at its exit line); tests: every failing test the log
 * names. When the exit lines and the failing steps do not pair up, the steps' lines are unknown (null). */
export function jobOf({ name, conclusion, steps }, log) {
  const failing = steps.filter((s) => s.conclusion === 'failure');
  const parts = log?.split(EXIT);
  const split = parts?.length - 1 === failing.length;
  const all = steps.map((s) => {
    const i = failing.indexOf(s);
    return { name: s.name, conclusion: s.conclusion, ...(split && i >= 0 ? stepOutput(parts[i]) : { tests: [], lines: null }) };
  });
  return { name, conclusion, steps: all, tests: log == null ? null : split ? all.flatMap((s) => s.tests) : failuresOf(log) };
}

/** The failures of a run's jobs (as jobOf gives them), each { key, kind, job, ... }: every failing test occurrence ('test', with its reason
 * and nth, its place among the job's failures of that key); each failing step that names no test ('step', with its lines); a failed job
 * with neither ('job'); a job that timed out or was cancelled ('incomplete'), whatever else it named. */
export function failuresOfRun(jobs) {
  const out = [];
  for (const j of jobs) {
    const incomplete = INCOMPLETE.has(j.conclusion);
    if (incomplete) out.push({ key: `job ${j.name}`, kind: 'incomplete', job: j.name, reason: j.conclusion });
    else if (j.conclusion !== 'failure') continue;
    const seen = new Map();
    for (const t of j.tests ?? []) {
      seen.set(t.key, (seen.get(t.key) ?? 0) + 1);
      out.push({ ...t, kind: 'test', job: j.name, nth: seen.get(t.key) });
    }
    const bare = j.steps.filter((s) => s.conclusion === 'failure' && !s.tests.length);
    for (const s of bare) out.push({ key: `${j.name} > step "${s.name}"`, kind: 'step', job: j.name, step: s.name, lines: s.lines });
    if (!incomplete && !seen.size && !bare.length) out.push({ key: `job ${j.name}`, kind: 'job', job: j.name, reason: j.conclusion });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** The completed jobs (success or failure) of the push runs at the merge base, by name. A run at another commit says nothing. A run:
 * { sha, jobs }. */
export function baseHistory(baseRuns, mergeBase) {
  const byJob = new Map();
  for (const run of baseRuns.filter((r) => r.sha === mergeBase)) for (const j of run.jobs) {
    if (['success', 'failure'].includes(j.conclusion) && !byJob.has(j.name)) byJob.set(j.name, j);
  }
  return byJob;
}

const reasons = (run, key) => run.filter((o) => o.key === key).map((o) => o.reason);

/** Pairs each reason of `from` with an equal one of `to`, each used once: per reason of `from`, whether it found one; and those of `to` left. */
export function pair(from, to) {
  const left = [...to];
  const paired = from.map((r) => { const i = left.indexOf(r); if (i >= 0) left.splice(i, 1); return i >= 0; });
  return { paired, left };
}

const failsIn = (run, f) => reasons(run, f.key).length >= f.nth;

/** One test occurrence's verdict from its file's runs alone that finished, each a list of { key, reason }: the runs at the head, then the
 * runs at the base (none when the head's first run passed). */
export function verdict(f, heads, bases) {
  const failing = heads.filter((h) => failsIn(h, f));
  if (!failing.length) return 'passes alone';
  const at = bases.map((b) => pair(reasons(failing[0], f.key), reasons(b, f.key)));
  if (at[0]?.paired[f.nth - 1]) return 'base';
  if (failing.length < heads.length) return 'flaky';
  if (at.some((a) => a.paired[f.nth - 1])) return 'base sometimes';
  return at.some((a) => a.left.length) ? 'changed' : 'new';
}

const unknown = (how) => ({ verdict: 'unknown', how });

/** A failing step that names no test, against that step in the merge base's run (h: its job there). */
function stepVerdict(f, h) {
  if (!f.lines) return unknown("its output could not be told apart from the job's other failing steps");
  if (!h) return unknown('no completed CI run of that job at the merge base');
  const s = h.steps.find((x) => x.name === f.step);
  if (s?.conclusion === 'success') return { verdict: 'new', how: "the merge base's CI run passed that step" };
  if (s?.conclusion !== 'failure') return unknown(`that step in the merge base's CI run: ${s?.conclusion ?? 'not there'}`);
  if (!s.lines) return unknown("that step failed in the merge base's CI run, its output unknown");
  const extra = f.lines.filter((l) => !s.lines.includes(l));
  return extra.length ? { verdict: 'new', how: `prints ${extra.length} line(s) that step in the merge base's CI run did not: ${extra.slice(0, 3).join(' / ').slice(0, 300)}` }
    : { verdict: 'base', how: "the merge base's CI run failed that step with the same lines" };
}

/** A failed job with no failing step and no failing test, against that job in the merge base's run. */
function jobVerdict(f, h) {
  if (!h) return unknown('no completed CI run of that job at the merge base');
  if (h.conclusion === 'success') return { verdict: 'new', how: "the merge base's CI run of that job passed" };
  if (!h.steps.some((s) => s.conclusion === 'failure')) return { verdict: 'base', how: "the merge base's CI run of that job failed with no failing step too" };
  return unknown(`the merge base's CI run of that job failed at ${h.steps.filter((s) => s.conclusion === 'failure').map((s) => `step "${s.name}"`).join(', ')}`);
}

/** Each failure with its verdict and how it was reached. history: baseHistory of the runs at the merge base. runFile(side, plan) runs one
 * file alone at 'head' or 'base': a list of { key, reason }, or why it gave none; prepare(side, plan) a plan's build steps (null, or what
 * failed), once per side and package.
 * 1. Each test's file runs once at the head; the base runs it only for a test that failed there. Fails at both for the same reason: a base
 * red. Passes at the head: uncertain, not run again (more runs would only tell flaky from order-dependent).
 * 2. A test that failed at the head and is no base red runs ALONE_TRIES times at the head, then, still failing every run, up to
 * ALONE_TRIES times at the base until a run fails it the same way. Past CONFIRM_CAP new reds the rest stay unconfirmed.
 * Both run the plans with no build step first: a suite job's build rewrites the dist that the checks job's freshness tests read.
 * Past the deadline a failure is 'not checked'. */
export function check(failures, history, { plan, runFile, prepare, now = Date.now, deadline = Infinity }) {
  const out = failures.map((f) => {
    const h = history.get(f.job);
    if (f.kind === 'incomplete') {
      return { ...f, verdict: 'incomplete', how: `the job ${f.reason === 'timed_out' ? 'timed out' : 'was cancelled'}, so what it did not reach is not judged; that job in the merge base's CI run: ${h?.conclusion ?? 'none completed'}` };
    }
    if (f.kind === 'step') return { ...f, ...stepVerdict(f, h) };
    if (f.kind === 'job') return { ...f, ...jobVerdict(f, h) };
    const inCi = failures.filter((g) => g.kind === 'test' && g.job === f.job && g.key === f.key).map((g) => g.reason);
    if (h?.tests && pair(inCi, reasons(h.tests, f.key)).paired[f.nth - 1]) return { ...f, verdict: 'base', how: 'the same failure in CI at the merge base' };
    const p = plan(f.job, f.key.split(' > ')[0]);
    return p ? { ...f, plan: p, heads: [], bases: [] } : { ...f, ...unknown('no package runs its file') };
  });
  const ran = new Map(), built = new Map();
  const step = (f, side, n) => {
    if (now() > deadline) return { verdict: 'not checked', how: `over the time budget before run ${n + 1} alone at the ${side}` };
    const p = f.plan, id = `${side} ${p.pkg} ${p.pre.length} ${p.argv.at(-1)} ${n}`, buildId = `${side} ${p.pkg}`;
    if (p.pre.length && !built.has(buildId)) built.set(buildId, prepare(side, p));
    if (built.get(buildId)) return unknown(`the build at the ${side} failed: ${built.get(buildId)}`);
    if (!ran.has(id)) ran.set(id, runFile(side, p));
    const result = ran.get(id);
    if (typeof result === 'string') return unknown(`run ${n + 1} alone at the ${side}: ${result}`);
    (side === 'head' ? f.heads : f.bases).push(result);
    return null;
  };
  const more = (f) => {
    while (f.heads.length < ALONE_TRIES) { const stop = step(f, 'head', f.heads.length); if (stop) return stop; }
    while (f.bases.length < ALONE_TRIES && ['new', 'changed'].includes(verdict(f, f.heads, f.bases))) {
      const stop = step(f, 'base', f.bases.length);
      if (stop) return stop;
    }
    return null;
  };
  const settle = (f) => {
    const failing = f.heads.filter((h) => failsIn(h, f)), ref = failing[0] && reasons(failing[0], f.key);
    const at = ref ? f.bases.map((b) => pair(ref, reasons(b, f.key))) : [];
    f.verdict = verdict(f, f.heads, f.bases);
    f.reason = ref?.[f.nth - 1] ?? f.reason;
    const flat = (r) => (r ?? '').replace(/\n/g, ' / ').slice(0, 200);
    const atHead = `failed ${failing.length} of ${f.heads.length} run(s) alone at the head`;
    f.how = {
      'passes alone': 'failed in the suite, passed its run alone at the head', flaky: atHead,
      base: 'failed alone at the head and at the base, the same way',
      'base sometimes': `${atHead}; at the base ${at.filter((a) => a.paired[f.nth - 1]).length} of ${at.length} the same way`,
      changed: `${atHead}; at the head: ${flat(f.reason)} | at the base: ${flat(at.find((a) => a.left.length)?.left[0])}`,
      new: `${atHead}, passed ${at.length} of ${at.length} alone at the base`,
    }[f.verdict];
  };
  const todo = out.filter((f) => f.plan);
  let confirmed = 0;
  for (const group of [todo.filter((f) => !f.plan.pre.length), todo.filter((f) => f.plan.pre.length)]) {
    const candidates = [];
    for (const f of group) {
      const stop = step(f, 'head', 0) ?? (failsIn(f.heads[0], f) ? step(f, 'base', 0) : null);
      if (stop) Object.assign(f, stop);
      else if (!failsIn(f.heads[0], f) || verdict(f, f.heads, f.bases) === 'base') settle(f);
      else candidates.push(f);
    }
    for (const f of candidates) {
      if (confirmed >= CONFIRM_CAP) {
        settle(f);
        Object.assign(f, { verdict: 'unconfirmed', how: `${f.how}; not run again: ${CONFIRM_CAP} new reds confirmed already` });
        continue;
      }
      const stop = more(f);
      if (stop) { Object.assign(f, stop); continue; }
      settle(f);
      if (groupOf(f.verdict) === 'new') confirmed++;
    }
  }
  return out.map(({ plan: _, heads: __, bases: ___, ...f }) => f);
}

/** 'new', 'base' or 'uncertain' (every verdict but these three). */
export const groupOf = (v) => ({ new: 'new', changed: 'new', base: 'base' })[v] ?? 'uncertain';

const LABEL = { changed: 'changed failure', 'passes alone': 'passed alone: order-dependent or flaky', flaky: 'flaky',
  'base sometimes': 'the base fails it only on a later run', unconfirmed: 'unconfirmed: past the confirmation cap',
  'not checked': 'not checked within the budget', unknown: 'unknown', incomplete: 'incomplete' };

/** The summary's lines: the finding first, then the new reds, the uncertain ones and the base reds, each in the words of its kind. */
export function report(results) {
  const [found, unsure, base] = ['new', 'uncertain', 'base'].map((g) => results.filter((r) => groupOf(r.verdict) === g));
  const lead = found.length ? `new reds found: ${found.length}` : 'no new red found';
  const lines = [unsure.length ? `${lead}; ${unsure.length} uncertain, see below` : lead];
  const what = (r) => ({ test: `${r.key}${r.nth > 1 ? ` (occurrence ${r.nth})` : ''} (${r.job})`, step: `step "${r.step}" of ${r.job}` }[r.kind] ?? `job ${r.job}`);
  const why = (r) => (r.kind === 'test' && r.verdict !== 'changed' ? `: ${(r.reason ?? '').split('\n')[0].slice(0, 160)}` : '');
  for (const [title, list] of [['new reds', found], ['uncertain', unsure], ['base reds', base]]) {
    if (!list.length) continue;
    lines.push('', `### ${title} (${list.length})`);
    for (const r of list) lines.push(`- ${LABEL[r.verdict] ? `[${LABEL[r.verdict]}] ` : ''}${what(r)}: ${r.how}${why(r)}`);
  }
  return lines;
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

/** Runs one file alone in the tree dirs[side]: its failures as failuresOf gives them, the tree's path in them made alike; or why there are
 * none: it did not run to its counts, or the tree lacks the file. Only a file the PR adds (at the head, not at the base) passes at the base
 * by being absent. */
export function runAlone(dirs, side, plan, timeout) {
  const file = plan.argv.at(-1), has = (s) => existsSync(join(dirs[s], 'packages', plan.pkg, file));
  if (!has(side)) return side === 'base' && has('head') ? [] : `${file} is not in the ${side} tree`;
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;   // set, a nested node --test reports to its parent runner instead of printing
  const out = (spawnSync(plan.argv[0], plan.argv.slice(1), { cwd: join(dirs[side], 'packages', plan.pkg), env, encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL' })
    .stdout ?? '').replace(ESC, '').replaceAll(resolve(dirs[side]), '<tree>');
  return /ℹ fail \d+/.test(out) ? failuresOf(out) : 'did not run to its counts';
}

/** Runs a plan's build steps in the tree at dir, each bounded by the time left() gives just before it: null when all exit 0, else what failed. */
export function build(dir, plan, left) {
  for (const cmd of plan.pre) {
    const timeout = left();
    if (timeout <= 0) return `${cmd}: not started, over the time budget`;
    const r = spawnSync('sh', ['-c', cmd], { cwd: join(dir, 'packages', plan.pkg), encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
    if (r.status !== 0) return `${cmd}: ${r.status === null ? `stopped (${r.signal})` : `exit ${r.status}`} ${(r.stderr ?? '').trim().split('\n').at(-1) ?? ''}`.trim();
  }
  return null;
}

export async function main(argv) {
  const arg = (name, env) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : process.env[env]; };
  const runId = arg('run', 'GITHUB_RUN_ID'), base = arg('base', 'GITHUB_BASE_REF'), repo = arg('repo', 'GITHUB_REPOSITORY');
  const baseDir = arg('base-dir', 'NEW_REDS_BASE_DIR');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const budget = Number(arg('budget-min', 'NEW_REDS_BUDGET_MIN') || 30) * 60_000;
  if (!runId || !base || !repo || !token || !baseDir) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables), --base-dir and GH_TOKEN or GITHUB_TOKEN');
  const deadline = Date.now() + budget, left = () => deadline - Date.now();
  const dirs = { head: HEAD_DIR, base: resolve(baseDir) };
  const sha = (dir, n = 40) => spawnSync('git', ['rev-parse', `--short=${n}`, 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  /** A run's completed jobs; the log only of a job that did not pass and is one of `names` (every one when absent). */
  const jobsOf = async (id, names) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed' && j.name !== 'new-reds').map(async (j) => {
      const wanted = !['success', 'skipped'].includes(j.conclusion) && (!names || names.has(j.name));
      return jobOf(j, wanted ? await api(`actions/jobs/${j.id}/logs`, true) : null);
    }));
  };
  const self = await api(`actions/runs/${runId}`);
  const mergeBase = sha(dirs.base);
  const { workflow_runs: atBase } = await api(`actions/workflows/${self.workflow_id}/runs?head_sha=${mergeBase}&event=push&status=completed&per_page=10`);
  const jobs = await jobsOf(runId);
  const failed = new Set(jobs.filter((j) => j.conclusion !== 'success').map((j) => j.name));
  const history = baseHistory(await Promise.all(atBase.map(async (b) => ({ sha: b.head_sha, jobs: await jobsOf(b.id, failed) }))), mergeBase);

  const times = [];
  const only = arg('only') && new RegExp(arg('only'));
  const results = check(failuresOfRun(jobs).filter((f) => !only || only.test(f.key)), history, {
    plan: (job, file) => planFor(job, file),
    prepare: (side, p) => build(dirs[side], p, left),
    runFile: (side, p) => {
      const t0 = Date.now(), found = runAlone(dirs, side, p, Math.max(1, left())), s = (Date.now() - t0) / 1000;
      times.push(s);
      console.log(`${side} ${p.pkg} ${p.argv.at(-1)}: ${typeof found === 'string' ? found : `${found.length} failed`} (${s.toFixed(1)} s)`);
      return found;
    },
    deadline,
  });

  const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
  for (const line of report(results)) summary(line);
  summary('');
  summary(`Advisory: this job passes whatever it finds. Tests ran alone at the head (${sha(dirs.head, 10)}) and at the merge base with ${base} (${mergeBase.slice(0, 10)}).`);
  summary(`CI at the merge base: ${atBase.length} completed push run(s); completed jobs among the failed ones: ${
    [...new Set(results.map((r) => r.job))].sort().map((j) => `${j} ${history.has(j) ? 'yes' : 'no'}`).join(', ') || 'none'}.`);
  if (times.length) {
    const sum = times.reduce((a, b) => a + b, 0);
    summary(`${times.length} rerun(s) in ${sum.toFixed(0)} s: ${(sum / times.length).toFixed(1)} s each on average, the longest ${Math.max(...times).toFixed(1)} s.`);
  }
  for (const r of results.filter((x) => groupOf(x.verdict) === 'new')) console.log(`::warning::new red: ${r.key}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
