#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TEST FILE TIMES (kanban #5405): ci.yml's node shards are cut by these times (test/perf-guards.mjs), not by file position, so
// no shard waits on another that drew the slow files. This reads the node shard logs of the release branch's last completed push runs
// whose eight shards all finished and writes packages/arena-node/test/timings.json: each test file's milliseconds, the median over the
// runs of the sum of its top-level tests. Only runs that had the file as the newest one has it count: a file cut in two is as long as it is now.
//
// The spec reporter names tests, not files, but it keeps each file's tests together, the files by name (node --test sorts them). That order is
// the shard's file list, which ci.yml prints ("shard files: ..."); a log from before that line has the files of the old cut, rebuilt here at
// the run's commit (position modulo SHARDS, the speed guards left out). The tests are cut into one run of tests per listed file, in order:
// the cut that puts the most tests in a file that runs a test of that name (git grep at the run's commit, imported test files included).
// A test whose name is built at run time goes with the tests around it, so its time may land in a neighbouring file of the same shard.
// --package arena-client does the same for the two parts of that suite (kanban #7772): their logs, its timings.json; the job that ran
// it uncut printed no list and had every test file of the run's commit.
//
//     GH_TOKEN=$(gh auth token) node tools/shard-timings.mjs --repo <owner/name> [--package arena-node|arena-client] [--branch worktree-health-199] [--runs 10] [--logs <dir>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const testDir = (pkg) => `packages/${pkg}/test`;
/** The jobs whose logs have a package's file times. */
const JOBS = { 'arena-node': /^node \((\d+)\)$/, 'arena-client': /^suite \(arena-client(?:, (\d+)\/(\d+))?\)$/ };

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;

/**
 * The top-level tests of a node --test spec log, in order, each { name, ms }; the file of each failing test the summary names; the
 * shard's files as ci.yml printed them, or null.
 */
export function testsOf(log) {
  const tests = [], failedIn = new Map();
  let summary = false, file = null, listed = null;
  for (const raw of log.split('\n')) {
    const line = raw.replace(ESC, '').replace(STAMP, '').trimEnd();
    if (line === '✖ failing tests:') { summary = true; continue; }
    if (summary) {
      const at = /^test at (.+?):\d+:\d+$/.exec(line);
      if (at) { file = at[1]; continue; }
      const fail = /^✖ (.+) \([\d.]+m?s\)$/.exec(line);
      if (fail && file) failedIn.set(fail[1], file);
      continue;
    }
    const list = /^shard files:((?: test\/[^ ]+\.test\.js)+)$/.exec(line);
    if (list) listed = list[1].trim().split(' ').map((f) => f.slice('test/'.length));
    const m = /^[✔✖⚠﹣] (.+) \(([\d.]+)ms\)(?: # .*)?$/.exec(line);
    if (m) tests.push({ name: m[1], ms: Number(m[2]) });
  }
  return { tests, failedIn, listed };
}

/** A test name as a JS string literal in single or double quotes writes it. */
const spellings = (name) => {
  const b = name.replace(/\\/g, '\\\\');
  return [...new Set([name, b.replace(/'/g, "\\'"), b.replace(/"/g, '\\"')])];
};

/**
 * For each name, the test files of dir at commit sha that run a test of that name: those whose source holds it, and those that
 * import a file (of any package's tests) that holds it, since an imported test file's tests run in the importer's process.
 */
export function runnersOf(names, sha, dir = testDir('arena-node')) {
  const back = new Map();
  for (const n of names) for (const s of spellings(n)) back.set(s, n);
  const git = (args, input) => execFileSync('git', args, { cwd: REPO_DIR, input, encoding: 'utf8', maxBuffer: 1 << 30 });
  const grep = (args, input) => { try { return git(['grep', '-o', '--no-color', ...args], input); } catch (e) { if (e.status === 1) return ''; throw e; } };
  const hits = (out) => out.split('\n').filter(Boolean).map((line) => { const rest = line.slice(sha.length + 1), i = rest.indexOf(':'); return [rest.slice(0, i), rest.slice(i + 1)]; });
  const importers = new Map();
  for (const [file, spec] of hits(grep(['-E', "from '\\.\\.?/[^']+'", sha, '--', `${dir}/*.test.js`]))) {
    const target = posix.normalize(posix.join(dir, spec.slice(6, -1)));
    (importers.get(target) ?? importers.set(target, new Set()).get(target)).add(posix.basename(file));
  }
  const runners = new Map();
  for (const [file, text] of hits(grep(['-F', '-f', '-', sha, '--', 'packages/*/test/*.js', 'packages/*/test/*.mjs'], [...back.keys()].join('\n') + '\n'))) {
    const name = back.get(text);
    if (name === undefined) continue;
    const set = runners.get(name) ?? runners.set(name, new Set()).get(name);
    if (posix.dirname(file) === dir && file.endsWith('.test.js')) set.add(posix.basename(file));
    for (const f of importers.get(file) ?? []) set.add(f);
  }
  return { runners, importers };
}

const show = (sha, path) => execFileSync('git', ['show', `${sha}:${path}`], { cwd: REPO_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
/** The SHARDS of ci.yml at commit sha. */
const shardsAt = (sha) => Number(/SHARDS:\s*(\d+)/.exec(show(sha, '.github/workflows/ci.yml'))[1]);

/**
 * The old cut's shard k at commit sha: the test files sorted, the speed guards of that commit left out (none before #5149), those at
 * position k modulo SHARDS.
 */
export function oldShard(sha, k) {
  const shards = shardsAt(sha);
  let pg = '';
  try { pg = show(sha, `${testDir('arena-node')}/perf-guards.mjs`); } catch {}
  const guards = new Set(pg.slice(pg.indexOf('PERF_GUARDS'), pg.indexOf('];')).match(/[\w.-]+\.test\.js/g));
  return filesAt(sha, testDir('arena-node')).filter((f) => !guards.has(f)).filter((_, i) => i % shards === k);
}

/** The test files of the folder dir at commit sha, by name. */
const filesAt = (sha, dir) => execFileSync('git', ['ls-tree', '--name-only', `${sha}:${dir}`], { cwd: REPO_DIR, encoding: 'utf8' }).split('\n')
  .filter((f) => f.endsWith('.test.js')).sort();

/**
 * The file of each test: the tests, in log order, cut into one run per file of order, in that order. The cut puts the most tests in a file
 * that runs a test of their name; a file gets no test only at a cost (it may have none: every test of it skipped by name filters).
 */
export function placeTests(tests, runners, order) {
  if (!tests.length) return [];   // a shard that failed before its tests ran
  const HIT = 1000, EMPTY = 100;
  const hit = (i, j) => (runners.get(tests[i].name)?.has(order[j]) || tests[i].name.endsWith(`/${order[j]}`) ? HIT : 0);
  const from = tests.map(() => new Int32Array(order.length));
  let prev = order.map((_, j) => hit(0, j) - EMPTY * j);
  for (let i = 1; i < tests.length; i++) {
    const cur = new Array(order.length);
    let reach = -Infinity, reachFrom = -1;   // the best way into file j from an earlier file, net of the files it skips
    for (let j = 0; j < order.length; j++) {
      if (j > 0) { reach -= EMPTY; if (prev[j - 1] >= reach) { reach = prev[j - 1]; reachFrom = j - 1; } }
      const stay = prev[j] >= reach;
      cur[j] = hit(i, j) + (stay ? prev[j] : reach);
      from[i][j] = stay ? j : reachFrom;
    }
    prev = cur;
  }
  let j = 0;
  for (let k = 1; k < order.length; k++) if (prev[k] - EMPTY * (order.length - 1 - k) > prev[j] - EMPTY * (order.length - 1 - j)) j = k;
  const placed = new Array(tests.length);
  for (let i = tests.length - 1; i >= 0; i--) { placed[i] = order[j]; j = from[i][j]; }
  return placed;
}

/** Each file's milliseconds in the log of one job of pkg (k: the node shard): the sum of its top-level tests. Also the summary's failing tests
 * the placing got wrong. */
export function fileTimes(log, sha, k, pkg = 'arena-node') {
  const { tests, failedIn, listed } = testsOf(log), dir = testDir(pkg);
  const order = listed ?? (pkg === 'arena-node' ? oldShard(sha, k) : filesAt(sha, dir));
  const { runners, importers } = runnersOf(new Set(tests.map((t) => t.name)), sha, dir);
  const files = placeTests(tests, runners, order);
  const ms = new Map();
  for (const [i, t] of tests.entries()) ms.set(files[i], (ms.get(files[i]) ?? 0) + t.ms);
  const misplaced = tests.flatMap((t, i) => {
    const at = failedIn.get(t.name);
    const p = at && posix.join(posix.dirname(dir), at);
    return !p || p === posix.join(dir, files[i]) || importers.get(p)?.has(files[i]) ? [] : [`${t.name}: ${files[i]}, not ${at}`];
  });
  return { ms, tests: tests.length, failures: failedIn.size, misplaced, empty: order.filter((f) => !ms.has(f)) };
}

/** file -> its time, for the files of the newest run: the median over the runs whose copy of the file (its git blob) is that run's. runs: newest
 * first, each { blobs: file -> blob, ms: file -> milliseconds }. */
export function timesOf(runs) {
  const files = new Set(runs.flatMap((r) => [...r.ms.keys()]).filter((f) => runs[0].blobs.has(f)));
  return new Map([...files].sort().flatMap((f) => {
    const xs = runs.filter((r) => r.ms.has(f) && r.blobs.get(f) === runs[0].blobs.get(f)).map((r) => r.ms.get(f));
    return xs.length ? [[f, Math.round(median(xs))]] : [];
  }));
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function main(argv) {
  const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
  const repo = arg('repo', process.env.GITHUB_REPOSITORY), branch = arg('branch', 'worktree-health-199');
  const want = Number(arg('runs', 10)), logs = arg('logs'), pkg = arg('package', 'arena-node');
  if (!Object.hasOwn(JOBS, pkg)) throw new Error(`no times of ${pkg}: ${Object.keys(JOBS).join(' or ')}`);
  const dir = testDir(pkg), out = join(REPO_DIR, dir, 'timings.json');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error('needs --repo <owner/name> (or GITHUB_REPOSITORY) and GH_TOKEN or GITHUB_TOKEN');
  const api = async (path, text = false) => {
    const ask = () => fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'shard-timings' } });
    const r = await ask().catch(ask);   // reading a run's logs blocks this process for half a minute: GitHub has closed the kept connection by then
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  const logOf = async (job) => {
    const file = logs && join(logs, `${job.id}.log`);
    if (file && existsSync(file)) return readFileSync(file, 'utf8');
    const text = await api(`actions/jobs/${job.id}/logs`, true);
    if (file) { mkdirSync(logs, { recursive: true }); writeFileSync(file, text); }
    return text;
  };
  const { workflow_runs: runs } = await api(`actions/workflows/ci.yml/runs?branch=${encodeURIComponent(branch)}&event=push&status=completed&per_page=100`);
  const sources = [], seen = [];
  for (const run of runs) {
    if (sources.length === want) break;
    const { jobs } = await api(`actions/runs/${run.id}/jobs?per_page=100`);
    const mine = jobs.filter((j) => JOBS[pkg].test(j.name));
    if (!mine.length || !mine.every((j) => ['success', 'failure'].includes(j.conclusion))) continue;
    try { execFileSync('git', ['cat-file', '-e', `${run.head_sha}^{commit}`], { cwd: REPO_DIR, stdio: 'ignore' }); }
    catch { execFileSync('git', ['fetch', '-q', 'origin', run.head_sha], { cwd: REPO_DIR, stdio: 'ignore' }); }
    // every shard or part once: a jobs list that lacks some (a partial answer) would weigh only the files of those it has
    const kOf = (j) => Number(JOBS[pkg].exec(j.name)[1] ?? 1);
    const ks = mine.map(kOf).sort((a, b) => a - b);
    const all = pkg === 'arena-node' ? [...Array(shardsAt(run.head_sha)).keys()] : [...Array(Number(JOBS[pkg].exec(mine[0].name)[2] ?? 1)).keys()].map((i) => i + 1);
    if (ks.join() !== all.join()) continue;
    let tests = 0, failures = 0;
    const blobs = new Map(execFileSync('git', ['ls-tree', run.head_sha, `${dir}/`], { cwd: REPO_DIR, encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n').map((l) => { const [about, path] = l.split('\t'); return [posix.basename(path), about.split(' ')[2]]; }));
    const times = new Map();
    const texts = await Promise.all(mine.map(logOf));   // read together: one after another, five runs took over two minutes (kanban #7671)
    for (const [i, job] of mine.entries()) {
      const t = fileTimes(texts[i], run.head_sha, kOf(job), pkg);
      for (const m of t.misplaced) console.error(`run ${run.id} ${job.name}: misplaced ${m}`);
      if (t.empty.length) console.error(`run ${run.id} ${job.name}: no test placed in ${t.empty.join(', ')}`);
      for (const [f, ms] of t.ms) times.set(f, ms);
      tests += t.tests; failures += t.failures;
    }
    seen.push({ blobs, ms: times });
    sources.push({ run: run.id, sha: run.head_sha.slice(0, 10), tests });
    console.error(`run ${run.id} at ${run.head_sha.slice(0, 10)}: ${tests} top-level tests, ${failures} failing ones checked against the summary's files`);
  }
  if (!sources.length) throw new Error(`no completed push run of ${branch} whose ${pkg} test jobs all finished`);
  const files = Object.fromEntries(timesOf(seen));
  writeFileSync(out, `${JSON.stringify({
    regenerate: 'GH_TOKEN=$(gh auth token) node tools/shard-timings.mjs --repo <owner/name>' + (pkg === 'arena-node' ? '' : ` --package ${pkg}`) + '  (kanban #5405)',
    ms: 'each test file: the median over the runs that had it as the newest one has it, of the sum of its top-level tests, in milliseconds',
    runs: sources,
    files,
  }, null, 1)}\n`);
  console.error(`${Object.keys(files).length} files from ${sources.length} runs -> ${dir}/timings.json`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
