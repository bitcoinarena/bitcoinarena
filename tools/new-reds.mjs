#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S REDS NEXT TO THE MERGE BASE'S (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and
// a red the PR adds hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This lists every failure of
// one CI run by what failed (a test: file > suites > name; a step: job > step; a job), with the reason CI printed, and next to it what the
// merge base's CI run did there (failed too, with its reason; passed; or no evidence), and for a test, its file run alone at the head and
// at the merge base. It compares no text and calls nothing old: the reader compares. Advisory: it exits 0 whatever it finds.
// The only CI history read is a completed push run at the merge base itself.
//
//     node tools/new-reds.mjs --base-dir <merge base tree>      (in the CI's new-reds job: GITHUB_RUN_ID, GITHUB_BASE_REF, GITHUB_REPOSITORY)
//     GH_TOKEN=$(gh auth token) node tools/new-reds.mjs --run <run id> --base worktree-health-199 --repo <owner/name> --base-dir <dir>
//         [--only <regex>: only the failures whose key matches] [--budget-min 30]
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HEAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const INCOMPLETE = new Set(['cancelled', 'timed_out', 'skipped']);
const SHARD = /^node \(\d+\)$/;   // arena-node's files move between shards when a PR adds one: a test's base evidence is any shard's

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;
const EXIT = /^.*##\[error\]Process completed with exit code (\d+)\.?\r?$/m;
const LIST = '✖ failing tests:';
const IN_LIST = /^$|^\s|^(test at |✖ |⚠ )/;

const clean = (raw) => raw.replace(ESC, '').replace(STAMP, '').trimEnd();
const treeName = (key) => key.slice(key.indexOf(' > ') + 3);   // a test's key without its file, as the tree of a log names it

/** A node --test log's tests. failed: every occurrence its "failing tests:" list names, in order, { key: "<file> > <suites> > <name>",
 * reason: the lines up to the first stack frame, as printed }; the suites come from the tree above the list, where the same "✖ <name>
 * (<duration>)" line sits under its "▶ <suite>" lines. passed: "<suites> > <name>" of each "✔" in the tree (the tree names no file). */
export function testsOf(log) {
  const failed = [], passed = new Set(), suites = new Map(), open = [];
  let inList = false, file = null, cur = null;
  const close = () => { if (cur) failed.push({ key: cur.key, reason: cur.reason.join('\n').trim() }); cur = null; };
  for (const raw of log.split('\n')) {
    const line = clean(raw);
    if (line === LIST) { inList = true; continue; }
    if (inList && !IN_LIST.test(line)) { close(); inList = false; }
    if (!inList) {
      const node = /^(\s*)([▶✖✔]) (.+)$/.exec(line);
      if (!node) continue;
      while (open.length && open.at(-1).indent >= node[1].length) open.pop();
      const path = open.map((s) => s.name);
      if (node[2] === '▶') open.push({ indent: node[1].length, name: node[3] });
      else if (node[2] === '✖') suites.set(node[3], path);
      else passed.add([...path, node[3].replace(/ \([\d.]+m?s\)$/, '')].join(' > '));
      continue;
    }
    const at = /^test at (.+?):\d+:\d+$/.exec(line);
    const fail = /^(\s*)✖ ((.+) \([\d.]+m?s\))$/.exec(line);
    if (at || fail) close();
    if (at) { file = at[1]; continue; }
    if (fail) { cur = { key: [file ?? '?', ...(suites.get(fail[2]) ?? []), fail[3]].join(' > '), reason: [], indent: fail[1].length + 2 }; continue; }
    if (cur && /^\s+at /.test(line)) { close(); continue; }
    if (cur) cur.reason.push(line.slice(Math.min(cur.indent, line.length - line.trimStart().length)));
  }
  close();
  return { failed, passed };
}

/** A failing step's error lines, as printed: its "##[error]" annotations, and the lines that are not the test runner's own (passing tests,
 * suites, counts, the failing tests' list). A step whose output names failing tests keeps only the lines printed after that list. */
export function stepLines(own) {
  const named = own.includes(LIST);
  let seen = false, inList = false;
  const out = [];
  for (const line of own) {
    if (line === LIST) { seen = inList = true; continue; }
    if (inList && IN_LIST.test(line)) continue;
    inList = false;
    if (line.startsWith('##[error]') || (line.trim() && !line.startsWith('##[') && !/^\s*[✔ℹ▶] /.test(line) && (!named || seen))) out.push(line);
  }
  return out;
}

/** A job of a run from the API ({ name, conclusion, steps: [{ name, conclusion }] }) and its log (null when not read). Each failing step's
 * part of the log ends at its exit line; its output starts after its "Run" header. A failing step gets its error lines, its exit code and
 * how many failing tests it names; when the exit lines and the failing steps do not pair up, its lines are null. tests: testsOf the log. */
export function jobOf({ name, conclusion, steps }, log) {
  const failing = steps.filter((s) => s.conclusion === 'failure');
  const parts = log?.split(EXIT);
  const split = parts && (parts.length - 1) / 2 === failing.length;
  const all = steps.map((s) => {
    const i = failing.indexOf(s);
    if (!split || i < 0) return { name: s.name, conclusion: s.conclusion, lines: null };
    const lines = parts[2 * i].split('\n').map(clean);
    const run = lines.findLastIndex((l) => l.startsWith('##[group]Run '));
    const end = run < 0 ? -1 : lines.indexOf('##[endgroup]', run);
    const own = lines.slice(end < 0 ? run + 1 : end + 1);
    return { name: s.name, conclusion: s.conclusion, lines: stepLines(own), exit: parts[2 * i + 1], named: testsOf(own.join('\n')).failed.length };
  });
  return { name, conclusion, steps: all, tests: log == null ? null : testsOf(log) };
}

/** The failures of a run's jobs (as jobOf gives them): each failing test ('test', its reasons: one per occurrence), each failing step
 * ('step'), a failed job with neither ('job'), and each job that timed out, was cancelled or skipped ('incomplete'). */
export function failuresOfRun(jobs) {
  const out = [];
  for (const j of jobs) {
    if (INCOMPLETE.has(j.conclusion)) out.push({ key: `job ${j.name}`, kind: 'incomplete', job: j.name, conclusion: j.conclusion });
    else if (j.conclusion !== 'failure') continue;
    const tests = Map.groupBy(j.tests?.failed ?? [], (t) => t.key);
    for (const [key, list] of tests) out.push({ key, kind: 'test', job: j.name, reasons: list.map((t) => t.reason) });
    const failing = j.steps.filter((s) => s.conclusion === 'failure');
    for (const s of failing) {
      out.push({ key: `${j.name} > step "${s.name}"`, kind: 'step', job: j.name, step: s.name, lines: s.lines, exit: s.exit, named: s.named });
    }
    if (j.conclusion === 'failure' && !tests.size && !failing.length) out.push({ key: `job ${j.name}`, kind: 'job', job: j.name });
  }
  return out;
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

const noEvidence = (why) => ({ state: 'none', why });

/** What the merge base's CI run did where the head failed: { state: 'failed', reasons | lines, ... }, { state: 'passed', why } or
 * { state: 'none', why }; for an incomplete job only { why }. */
export function baseOf(f, history) {
  if (f.kind === 'test') {
    const peers = [...history.values()].filter((j) => (j.name === f.job || (SHARD.test(f.job) && SHARD.test(j.name))) && j.tests);
    if (!peers.length) return noEvidence(`no log of a completed CI run of ${f.job} at the merge base`);
    const failed = peers.flatMap((j) => j.tests.failed.filter((t) => t.key === f.key).map((t) => ({ job: j.name, reason: t.reason })));
    if (failed.length) return { state: 'failed', reasons: failed.map((t) => t.reason), jobs: [...new Set(failed.map((t) => t.job))] };
    const passedIn = peers.filter((j) => j.tests.passed.has(treeName(f.key)));
    if (passedIn.length) return { state: 'passed', why: `passed there (${passedIn.map((j) => j.name).join(', ')})` };
    return noEvidence(`not in the log of ${peers.map((j) => j.name).join(', ')} at the merge base`);
  }
  const h = history.get(f.job);
  if (!h) return noEvidence(`no completed CI run of ${f.job} at the merge base`);
  if (f.kind === 'incomplete') return { why: `that job there: ${h.conclusion}` };
  if (f.kind === 'job') {
    if (h.conclusion === 'success') return { state: 'passed', why: 'that job passed there' };
    const at = h.steps.filter((s) => s.conclusion === 'failure').map((s) => `step "${s.name}"`);
    return { state: 'failed', why: at.length ? `that job failed there at ${at.join(', ')}` : 'that job failed there with no failing step' };
  }
  const s = h.steps.find((x) => x.name === f.step);
  if (s?.conclusion === 'success') return { state: 'passed', why: 'that step passed there' };
  if (s?.conclusion !== 'failure') return noEvidence(`that step there: ${s?.conclusion ?? 'not in the job'}`);
  return { state: 'failed', lines: s.lines, exit: s.exit, named: s.named };
}

/** Each failure with base (baseOf) and, for a test, alone: its file run alone at the head, then, when it ran, at the base if it failed
 * there, each { state: 'failed', reasons } | 'passed' | 'absent' (the run did not report it) | 'not run' (why) | 'no result' (why).
 * runFile(side, plan) runs one file alone (testsOf of its output, or why it gave none); prepare(side, plan) a plan's build steps (null, or
 * what failed), once per side and package. The plans with no build step run first: a suite job's build rewrites the dist that the checks
 * job's freshness tests read. Within each, the tests that did not fail at the base run first, so the time budget goes to them. */
export function check(failures, history, { plan, runFile, prepare, now = Date.now, deadline = Infinity }) {
  const out = failures.map((f) => ({ ...f, base: baseOf(f, history) }));
  const ran = new Map(), built = new Map();
  const alone = (f, p, side) => {
    if (now() >= deadline) return { state: 'not run', why: 'over the time budget' };
    const buildId = `${side} ${p.pkg}`;
    if (p.pre.length && !built.has(buildId)) built.set(buildId, prepare(side, p));
    if (built.get(buildId)) return { state: 'not run', why: `the build at the ${side} failed: ${built.get(buildId)}` };
    const id = `${side} ${p.pkg} ${p.pre.length} ${p.argv.at(-1)}`;
    if (!ran.has(id)) ran.set(id, runFile(side, p));
    const r = ran.get(id);
    if (typeof r === 'string') return { state: 'no result', why: r };
    const reasons = r.failed.filter((t) => t.key === f.key).map((t) => t.reason);
    if (reasons.length) return { state: 'failed', reasons };
    return { state: r.passed.has(treeName(f.key)) ? 'passed' : 'absent' };
  };
  const rank = { passed: 0, none: 1, failed: 2 };
  const todo = out.filter((f) => f.kind === 'test').map((f) => [f, plan(f.job, f.key.split(' > ')[0])])
    .sort(([a, p], [b, q]) => (p?.pre.length ? 1 : 0) - (q?.pre.length ? 1 : 0) || rank[a.base.state] - rank[b.base.state]);
  for (const [f, p] of todo) {
    if (!p) { f.alone = { head: { state: 'not run', why: 'no package runs its file' } }; continue; }
    const head = alone(f, p, 'head');
    f.alone = head.state === 'not run' ? { head }
      : { head, base: head.state === 'failed' ? alone(f, p, 'base') : { state: 'not run', why: 'it did not fail alone at the head' } };
  }
  return out;
}

const SHOWN = 5;       // occurrences shown per view; the count covers all
const CHARS = 800;     // characters of a reason shown
const HEAD_LINES = 10, TAIL_LINES = 20, LINE_CHARS = 300;   // a step's error lines shown: the first and the last, each cut at its length

const cut = (text, n) => (text.length > n ? `${text.slice(0, n)}… (${text.length - n} more characters)` : text);
const times = (n) => `${n} time${n === 1 ? '' : 's'}`;

/** A text as a fenced block under a list item, the fence longer than any run of backticks in it. */
function block(text) {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return [`    ${fence}`, ...text.split('\n').map((l) => `    ${l}`), `    ${fence}`];
}

const reasonBlocks = (reasons) => [...reasons.slice(0, SHOWN).flatMap((r) => block(cut(r, CHARS))),
  ...(reasons.length > SHOWN ? [`    (${reasons.length - SHOWN} more occurrence(s) not shown)`] : [])];

function lineBlock(lines) {
  if (!lines.length) return [];
  const shown = lines.length > HEAD_LINES + TAIL_LINES
    ? [...lines.slice(0, HEAD_LINES), `… ${lines.length - HEAD_LINES - TAIL_LINES} more lines …`, ...lines.slice(-TAIL_LINES)] : lines;
  return block(shown.map((l) => cut(l, LINE_CHARS)).join('\n'));
}

const stepText = (s, lead = '') => {
  const failed = `${lead}failed${s.exit ? ` (exit code ${s.exit})` : ''}`;
  if (!s.lines) return [`${failed}, its lines could not be split out of the job log`];
  const named = s.named ? `; names ${s.named} failing test(s), listed on their own` : '';
  return s.lines.length ? [`${failed}${named}:`, ...lineBlock(s.lines)] : [`${failed}, printed no error lines${named}`];
};

const outcome = (o) => ({
  failed: () => [`failed, ${times(o.reasons.length)}:`, ...reasonBlocks(o.reasons)],
  passed: () => ['passed'],
  absent: () => ['the run did not report this test'],
  'not run': () => [`not run: ${o.why}`],
  'no result': () => [`no result: ${o.why}`],
})[o.state]();

/** One failure's lines: what it is, then each view of it under its own label. */
function entry(f) {
  const item = (label, [first, ...rest]) => [`  - ${label}: ${first}`, ...rest];
  if (f.kind === 'incomplete') return [`- job ${f.job}: ${f.conclusion}; ${f.base.why}`];
  if (f.kind === 'job') return [`- job ${f.job}: failed with no failing step`, ...item('base CI', [f.base.why])];
  const base = f.base.state !== 'failed' ? [f.base.why] : f.kind === 'step' ? stepText(f.base, 'failed there too: ')
    : [`failed there too, ${times(f.base.reasons.length)} (${f.base.jobs.join(', ')}):`, ...reasonBlocks(f.base.reasons)];
  if (f.kind === 'step') return [`- step "${f.step}" of ${f.job}`, ...item('head CI', stepText(f)), ...item('base CI', base)];
  return [`- test ${f.key} (${f.job})`, ...item('head CI', outcome({ state: 'failed', reasons: f.reasons })), ...item('base CI', base),
    ...item('alone at the head', outcome(f.alone.head)), ...(f.alone.base ? item('alone at the base', outcome(f.alone.base)) : [])];
}

/** The summary's lines: the counts, then the failures by what the merge base's CI run did there, then the incomplete jobs. */
export function report(results) {
  const failures = results.filter((r) => r.kind !== 'incomplete'), incomplete = results.filter((r) => r.kind === 'incomplete');
  const [only, also, none] = ['passed', 'failed', 'none'].map((s) => failures.filter((r) => r.base.state === s));
  const lines = [`${failures.length} failures at head: ${only.length} failed only at head, ${also.length} also failed at base (reasons shown, compare them), ${none.length} with no base evidence; ${incomplete.length} incomplete jobs`];
  for (const [title, list] of [['failed only at head', only], ['also failed at base: compare the reasons', also], ['no base evidence', none], ['incomplete jobs', incomplete]]) {
    if (!list.length) continue;
    lines.push('', `### ${title} (${list.length})`);
    for (const r of list) lines.push(...entry(r));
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

/** Runs one file alone in the tree dir: its tests as testsOf gives them, or 'did not run to its counts'. */
export function runAlone(dir, plan, timeout) {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;   // set, a nested node --test reports to its parent runner instead of printing
  // setsid(1) makes the run a process group of its own, killed whole once the run returns: a SIGKILL to node --test alone leaves its test
  // file's process running (uutils timeout, Ubuntu 26.04's, sends -s KILL to its child only)
  const r = spawnSync('setsid', plan.argv, { cwd: join(dir, 'packages', plan.pkg), env, encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL' });
  if (r.pid) try { process.kill(-r.pid, 'SIGKILL'); } catch { /* every process of the run has ended */ }
  const out = r.stdout ?? '';
  return /ℹ fail \d+/.test(out.replace(ESC, '')) ? testsOf(out) : 'did not run to its counts';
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
  const budgetMin = Number(arg('budget-min', 'NEW_REDS_BUDGET_MIN') || 30);
  if (!runId || !base || !repo || !token || !baseDir) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables), --base-dir and GH_TOKEN or GITHUB_TOKEN');
  const deadline = Date.now() + budgetMin * 60_000, left = () => deadline - Date.now();
  const dirs = { head: HEAD_DIR, base: resolve(baseDir) };
  const sha = (dir, n = 40) => spawnSync('git', ['rev-parse', `--short=${n}`, 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  /** A run's completed jobs, the log only of those wanted(job) picks. */
  const jobsOf = async (id, wanted) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed' && j.name !== 'new-reds')
      .map(async (j) => jobOf(j, wanted(j) ? await api(`actions/jobs/${j.id}/logs`, true) : null)));
  };
  const self = await api(`actions/runs/${runId}`);
  const mergeBase = sha(dirs.base);
  const { workflow_runs: atBase } = await api(`actions/workflows/${self.workflow_id}/runs?head_sha=${mergeBase}&event=push&status=completed&per_page=10`);
  const jobs = await jobsOf(runId, (j) => !['success', 'skipped'].includes(j.conclusion));
  const failed = jobs.filter((j) => j.conclusion !== 'success').map((j) => j.name);
  const read = (name) => failed.includes(name) || (SHARD.test(name) && failed.some((n) => SHARD.test(n)));
  const history = baseHistory(await Promise.all(atBase.map(async (b) => ({ sha: b.head_sha,
    jobs: await jobsOf(b.id, (j) => read(j.name) && ['success', 'failure'].includes(j.conclusion)) }))), mergeBase);

  const runs = { head: [], base: [] };
  const only = arg('only') && new RegExp(arg('only'));
  const results = check(failuresOfRun(jobs).filter((f) => !only || only.test(f.key)), history, {
    plan: (job, file) => planFor(job, file),
    prepare: (side, p) => build(dirs[side], p, left),
    runFile: (side, p) => {
      if (!existsSync(join(dirs[side], 'packages', p.pkg, p.argv.at(-1)))) return `${p.argv.at(-1)} is not in the ${side} tree`;
      const t0 = Date.now(), found = runAlone(dirs[side], p, Math.max(1, left())), s = (Date.now() - t0) / 1000;
      runs[side].push(s);
      console.log(`${side} ${p.pkg} ${p.argv.at(-1)}: ${typeof found === 'string' ? found : `${found.failed.length} failed`} (${s.toFixed(1)} s)`);
      return found;
    },
    deadline,
  });

  const summary = (s) => { console.log(s); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
  for (const line of report(results)) summary(line);
  summary('');
  summary(`Advisory: this job never fails the run and compares no text. Head ${sha(dirs.head, 10)}, merge base with ${base} ${mergeBase.slice(0, 10)}: ${atBase.length} completed push run(s) of this workflow there.`);
  const all = [...runs.head, ...runs.base];
  summary(all.length ? `Run alone: ${runs.head.length} test file(s) at the head, ${runs.base.length} at the merge base, ${all.reduce((a, b) => a + b, 0).toFixed(0)} s in all, the longest ${Math.max(...all).toFixed(1)} s.`
    : 'Run alone: no test file.');
  const late = results.filter((r) => [r.alone?.head, r.alone?.base].some((o) => o?.why === 'over the time budget')).length;
  if (late) summary(`${late} test(s) not run alone at one side or both: over the time budget of ${budgetMin} min.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
