#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PR'S REDS NEXT TO THE MERGE BASE'S (kanban #5404): the base line keeps a few dozen red tests, so a PR's CI is red whatever it does, and
// a red the PR adds hides among them (PR #316 added the K-28 red; it was found only by a comparison by hand). This lists every failure of
// one CI run by what failed (a test: file > suites > name; a step: job > step; a job), with what CI printed, and for a test its file run
// alone at the head and, when it failed there, alone at the merge base. A run alone knows its file; a CI log does not say which file a
// test of node's tree is in, so no test of a CI log is matched to a test of another log: the merge base's CI run is shown as it is, its
// jobs' own failures. It compares no text and calls nothing old: the reader compares. It exits 1 when the pull request brings a red of its own
// or one that could not be judged, a test red in the run and green alone at the head and a test job that named no failing test included
// (newReds; a missing merge base included), 2 when it could not read the run, else 0.
//
//     node tools/new-reds.mjs --base-dir <merge base tree>      (in the CI's new-reds job: GITHUB_RUN_ID, GITHUB_BASE_REF, GITHUB_REPOSITORY)
//     GH_TOKEN=$(gh auth token) node tools/new-reds.mjs --run <run id> --base worktree-health-199 --repo <owner/name> --base-dir <dir>
//         [--only <regex>: only the failures whose key matches] [--budget-min 20]
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findRun } from './same-tree.mjs';

const HEAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const INCOMPLETE = new Set(['cancelled', 'timed_out', 'skipped']);
const CAP_MS = 300_000, BUDGET_MIN = 20;

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const ESC = /\x1b\[[0-9;]*m/g;
const EXIT = /^.*##\[error\]Process completed with exit code (\d+)\.?\r?$/m;
const LIST = '✖ failing tests:';
const IN_LIST = /^$|^\s|^(test at |✖ |⚠ )/;
const DURATION = / \([\d.]+m?s\)(?: # .*)?$/;
const RUNNER = /^\s*([✔ℹ▶✖﹣⚠] |not ok \d+ )/;
const CRASH = /FATAL|Segmentation fault|Aborted|out of memory|SIGKILL|SIGABRT|[Uu]ncaught ?(?:[Ee]xception|\w*Error)/;
const CRASHES = new RegExp(CRASH, 'g');

const clean = (raw) => raw.replace(ESC, '').replace(STAMP, '').trimEnd();
const treeName = (key) => key.slice(key.indexOf(' > ') + 3);   // a test's key without its file, as the tree of a log names it

/** A node --test log's tests. failed: each entry of its "failing tests:" list, in order, { key: "<file> > <suites> > <name>", file (from
 * its "test at" line, null when it has none), text: its lines as printed up to the first stack frame, mark: its "✖" line }. The suites come
 * from the tree above the list: each entry takes the first "✖" line of the tree printed the same, not taken yet. unlisted: each "✖" (or TAP
 * "not ok") line of the tree that no entry took, a suite's closing line left out, { key: "? > <suites> > <name>", text }. tree: each
 * test line of the tree, in order, a suite's closing line left out, { name: "<suites> > <name>", state: passed, failed, skipped or todo,
 * line }. */
export function testsOf(log) {
  const failed = [], tree = [], marks = [], open = [];
  let inList = false, at = null, cur = null;
  const close = () => { if (cur) failed.push({ key: cur.key, file: cur.file, mark: cur.mark, text: cur.lines.join('\n').trimEnd() }); cur = null; };
  for (const raw of log.split('\n')) {
    const line = clean(raw);
    if (line === LIST) { close(); inList = true; continue; }
    if (inList && !IN_LIST.test(line)) { close(); inList = false; at = null; }
    if (!inList) {
      const tap = /^\s*not ok \d+ - (.+?)(?: # .*)?$/.exec(line);
      if (tap) { marks.push({ text: line, name: tap[1], path: [] }); continue; }
      const node = /^(\s*)([▶✖✔﹣⚠]) (.+)$/.exec(line);
      if (!node) continue;
      const indent = node[1].length, name = node[3].replace(DURATION, '');
      let closer = false;
      while (open.length && open.at(-1).indent >= indent) { const s = open.pop(); closer = s.indent === indent && s.name === name; }
      const path = open.map((s) => s.name);
      if (node[2] === '▶') { open.push({ indent, name: node[3] }); continue; }
      if (node[2] === '✖') marks.push({ text: line, mark: node[3], name, path, closer });
      const state = { '✖': 'failed', '﹣': 'skipped', '⚠': 'todo' }[node[2]] ?? (/ # TODO\b/.test(node[3]) ? 'todo' : 'passed');
      if (!closer) tree.push({ name: [...path, name].join(' > '), state, line });
      continue;
    }
    const testAt = /^test at (.+?):\d+:\d+$/.exec(line);
    const fail = /^\s*✖ (.+)$/.exec(line);
    if (testAt || fail) close();
    if (testAt) { at = { file: testAt[1], line }; continue; }
    if (fail) {
      const m = marks.find((k) => !k.taken && k.mark === fail[1]);
      if (m) m.taken = true;
      const file = at?.file ?? null;
      cur = { file, key: [file ?? '?', ...(m?.path ?? []), fail[1].replace(DURATION, '')].join(' > '), mark: line, lines: [...(at ? [at.line] : []), line] };
      at = null;
      continue;
    }
    if (cur && /^\s+at /.test(line)) { close(); continue; }
    if (cur) cur.lines.push(line);
  }
  close();
  const unlisted = marks.filter((k) => !k.taken && !k.closer).map((k) => ({ key: ['?', ...k.path, k.name].join(' > '), text: k.text }));
  return { failed, tree, unlisted };
}

/** The lines of an output that are not the runner's or the test runner's own (its tree, its counts, its failing-tests list), wherever they
 * stand: before the list, after it, or with no list at all; "##[error]" annotations kept. */
export function ownLines(lines) {
  let inList = false;
  const out = [];
  for (const line of lines) {
    if (line === LIST) { inList = true; continue; }
    if (inList && IN_LIST.test(line)) continue;
    inList = false;
    if (line.startsWith('##[error]') || (line.trim() && !line.startsWith('##[') && !RUNNER.test(line))) out.push(line);
  }
  return out;
}

/** A job of a run from the API ({ name, conclusion, html_url, steps: [{ name, conclusion }] }) and its log (null when not read); url: the
 * page of its own log. Each failing step's
 * part of the log ends at its exit line; its output starts after its "Run" header. A failing step gets its own lines (ownLines), its exit
 * code and how many failing tests it names; when the exit lines and the failing steps do not pair up, its lines are null. tests: testsOf. */
export function jobOf({ name, conclusion, steps, html_url: url }, log) {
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
    return { name: s.name, conclusion: s.conclusion, lines: ownLines(own), exit: parts[2 * i + 1], named: testsOf(own.join('\n')).failed.length };
  });
  return { name, conclusion, url, steps: all, tests: log == null ? null : testsOf(log) };
}

/** The failures of a run's jobs (as jobOf gives them), each with its job's url: each failing test ('test', texts: one per occurrence; file null when the log does
 * not name it, with files: the files the job's failing-tests list names, and unlisted when it is a tree line no list entry took), each
 * failing step ('step'), a failed job with neither ('job'), and each job that timed out, was cancelled or skipped ('incomplete'). silent: on
 * the step, job and incomplete entries of a job that failed, was cancelled or timed out and whose log names no failing test. */
export function failuresOfRun(jobs) {
  const out = [];
  for (const j of jobs) {
    if (!INCOMPLETE.has(j.conclusion) && j.conclusion !== 'failure') continue;
    const silent = j.conclusion !== 'skipped' && !j.tests?.failed.length && !j.tests?.unlisted.length ? { silent: true } : {};
    if (INCOMPLETE.has(j.conclusion)) out.push({ key: `job ${j.name}`, kind: 'incomplete', job: j.name, url: j.url, conclusion: j.conclusion, ...silent });
    const failed = j.tests?.failed ?? [], files = [...new Set(failed.map((t) => t.file).filter(Boolean))];
    const tests = Map.groupBy(failed, (t) => t.key), unlisted = Map.groupBy(j.tests?.unlisted ?? [], (t) => t.key);
    for (const [key, list] of tests) out.push({ key, kind: 'test', job: j.name, url: j.url, file: list[0].file, texts: list.map((t) => t.text), ...(list[0].file ? {} : { files }) });
    for (const [key, list] of unlisted) out.push({ key, kind: 'test', job: j.name, url: j.url, file: null, unlisted: true, texts: list.map((t) => t.text), files });
    const failing = j.steps.filter((s) => s.conclusion === 'failure');
    for (const s of failing) {
      out.push({ key: `${j.name} > step "${s.name}"`, kind: 'step', job: j.name, url: j.url, step: s.name, lines: s.lines, exit: s.exit, named: s.named, ...silent });
    }
    if (j.conclusion === 'failure' && !tests.size && !unlisted.size && !failing.length) out.push({ key: `job ${j.name}`, kind: 'job', job: j.name, url: j.url, ...silent });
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

/** The cut a job is one part of, when the files of a part are chosen anew for each run: 'node', 'suite (<package>' or null. */
const cutOf = (job) => /^(node|suite \([\w-]+(?=, ))/.exec(job)?.[1] ?? null;
const noEvidence = (why) => ({ state: 'none', why });

/** What the merge base's CI run did there. history: baseHistory's map, or why it was not read. A test gets only { why }: that job's
 * conclusion, its own failures listed apart. A step: { state: 'failed', lines, ..., url: the base job's }, { state: 'passed', why } or { state: 'none', why }. */
export function baseOf(f, history) {
  if (typeof history === 'string') return noEvidence(history);
  const h = history.get(f.job);
  if (!h) return noEvidence(`no completed CI run of ${f.job} at the merge base`);
  if (f.kind === 'incomplete') return { why: `that job there: ${h.conclusion}` };
  if (f.kind === 'test') {
    // the shards are cut anew for each run's files: which one had this file there is not known
    const cut = cutOf(f.job);
    if (cut) {
      const red = [...history.values()].filter((j) => cutOf(j.name) === cut && j.conclusion === 'failure').map((j) => j.name);
      return { why: red.length ? `failed at the merge base: ${red.join(', ')}; their own failures, not matched to this test, are under "merge base CI" below` : `no completed ${cut === 'node' ? 'node shard' : 'part of that suite'} failed at the merge base` };
    }
    const own = h.tests?.failed.length ? '; the base job\'s own failures, not matched to this test, are under "merge base CI" below' : '';
    return { why: `${f.job} at the merge base: ${h.conclusion}${own}` };
  }
  if (f.kind === 'job') {
    if (h.conclusion === 'success') return { state: 'passed', why: 'that job passed there' };
    const at = h.steps.filter((s) => s.conclusion === 'failure').map((s) => `step "${s.name}"`);
    return { state: 'failed', why: at.length ? `that job failed there at ${at.join(', ')}` : 'that job failed there with no failing step' };
  }
  const s = h.steps.find((x) => x.name === f.step);
  if (s?.conclusion === 'success') return { state: 'passed', why: 'that step passed there' };
  if (s?.conclusion !== 'failure') return noEvidence(`that step there: ${s?.conclusion ?? 'not in the job'}`);
  return { state: 'failed', lines: s.lines, exit: s.exit, named: s.named, url: h.url };
}

const notRun = (why) => ({ state: 'not run', why });

/** One test's outcome in a run alone: the run's own outcome when it gave no tests; ambiguous when its name occurs more than once in the
 * file (seen: each occurrence in the tree, in order; texts and lines as for failed); else failed (its texts, as printed, and the run's
 * own lines), passed, skipped or todo (line: its tree line), absent (the run did not report it; marks: the run's failing tests), or
 * unlisted: a failure line of the tree that no entry of the failing-tests list names in this file (a test of the same name that another
 * file registers, or output cut before the list), incomplete evidence (line, keys: the list's entries, lines). */
function outcomeOf(f, r) {
  if (r.state !== 'ran') return r;
  const texts = r.tests.failed.filter((t) => t.key === f.key).map((t) => t.text);
  const seen = r.tests.tree.filter((t) => t.name === treeName(f.key)), n = Math.max(seen.length, texts.length);
  if (n > 1) return { state: 'ambiguous', n, seen, texts, lines: r.lines };
  if (texts.length) return { state: 'failed', texts, lines: r.lines };
  if (!seen.length) return { state: 'absent', marks: r.tests.failed.map((t) => t.mark) };
  if (seen[0].state === 'failed') return { state: 'unlisted', line: seen[0].line, keys: r.tests.failed.map((t) => t.key), lines: r.lines };
  return seen[0].state === 'passed' ? { state: 'passed' } : { state: seen[0].state, line: seen[0].line };
}

/** Each failure with base (baseOf) and, for a test, alone. A test whose file the log names: its file run alone at the head, then at the
 * base when it failed at the head. A test whose file it does not name: each file the job's list names, run alone at the head.
 * runFile(side, plan, timeout) runs one file alone: { state: 'ran', tests, lines } | 'no result' (why, or timedOut) | 'not run' (why);
 * prepare(side, plan) a plan's build steps (null, or what failed), once per side and package. Each run is bounded by the per-file cap and
 * by the time left, and says which one stopped it. The plans with no build step run first: a suite job's build rewrites the dist that the
 * checks job's freshness tests read. */
export function check(failures, history, { plan, runFile, prepare, now = Date.now, deadline = Infinity, cap = CAP_MS, budgetMin = BUDGET_MIN }) {
  const out = failures.map((f) => ({ ...f, base: baseOf(f, history) }));
  const ran = new Map(), built = new Map();
  const over = () => notRun(`over the time budget of ${budgetMin} min`);
  const run = (side, p) => {
    const id = `${side} ${p.pkg} ${p.pre.length} ${p.argv.at(-1)}`;
    if (ran.has(id)) return ran.get(id);
    if (deadline - now() <= 0) return over();
    const buildId = `${side} ${p.pkg}`;
    if (p.pre.length && !built.has(buildId)) built.set(buildId, prepare(side, p));
    if (built.get(buildId)) return notRun(`the build at the ${side} failed: ${built.get(buildId)}`);
    const left = deadline - now();
    if (left <= 0) return over();
    const timeout = Math.min(cap, left);
    const r = runFile(side, p, timeout);
    const by = timeout === cap ? `the per-file cap of ${cap / 1000} s` : `the time budget of ${budgetMin} min`;
    const result = r.timedOut ? { state: 'no result', why: `stopped by ${by}` } : r;
    ran.set(id, result);
    return result;
  };
  const tests = out.filter((f) => f.kind === 'test');
  const known = tests.filter((f) => f.file).map((f) => [f, plan(f.job, f.file)]).sort(([, p], [, q]) => (p?.pre.length ? 1 : 0) - (q?.pre.length ? 1 : 0));
  for (const [f, p] of known) {
    if (!p) { f.alone = { head: notRun('no package runs its file') }; continue; }
    const head = outcomeOf(f, run('head', p));
    const noBase = head.state === 'passed' || head.state === 'ambiguous' ? 'it did not fail alone at the head' : 'no result alone at the head';
    f.alone = head.state === 'not run' ? { head } : { head, base: head.texts?.length ? outcomeOf(f, run('base', p)) : notRun(noBase) };
  }
  for (const f of tests.filter((t) => !t.file)) {
    f.alone = f.files.map((file) => { const p = plan(f.job, file); return { file, run: p ? run('head', p) : notRun('no package runs it') }; });
  }
  return out;
}

const SHOWN = 5;       // occurrences shown per view; the count covers all
const CHARS = 800;     // characters of a text shown
const HEAD_LINES = 10, TAIL_LINES = 20, LINE_CHARS = 300;   // lines shown: the first and the last, each cut at its length
const CRASH_LINES = 50, CRASH_CHARS = 2000;   // crash-marker lines shown per step, each cut at its length
const EDGE = 64;       // characters of each of two lines read for a marker split over them

const cut = (text, n) => (text.length > n ? `${text.slice(0, n)}… (${text.length - n} more characters)` : text);
const times = (n) => `${n} time${n === 1 ? '' : 's'}`;

/** A text as a fenced block under a list item, the fence longer than any run of backticks in it. */
function block(text) {
  let ticks = 3;
  for (const m of text.matchAll(/`+/g)) ticks = Math.max(ticks, m[0].length + 1);
  const fence = '`'.repeat(ticks);
  return [`    ${fence}`, ...text.split('\n').map((l) => `    ${l}`), `    ${fence}`];
}

const textBlocks = (texts) => [...texts.slice(0, SHOWN).flatMap((r) => block(cut(r, CHARS))),
  ...(texts.length > SHOWN ? [`    (${texts.length - SHOWN} more occurrence(s) not shown)`] : [])];

function lineBlock(lines) {
  if (!lines.length) return [];
  const shown = lines.length > HEAD_LINES + TAIL_LINES
    ? [...lines.slice(0, HEAD_LINES), `… ${lines.length - HEAD_LINES - TAIL_LINES} more lines …`, ...lines.slice(-TAIL_LINES)] : lines;
  return block(shown.map((l) => cut(l, LINE_CHARS)).join('\n'));
}

/** Whether a crash marker runs from line a into line b, joined as printed or by a space, as a log may break a long line. */
const crosses = (a, b) => ['', ' '].some((gap) => {
  const tail = a.slice(-EDGE);
  for (const m of `${tail}${gap}${b.slice(0, EDGE)}`.matchAll(CRASHES)) if (m.index < tail.length && m.index + m[0].length > tail.length + gap.length) return true;
  return false;
});

/** The lines with a crash marker, or with a part of one split over two lines: n of them, the first CRASH_LINES shown, each cut. */
function crashLines(lines) {
  const shown = [];
  let n = 0, fromPrev = false;
  for (let i = 0; i < lines.length; i++) {
    const intoNext = i + 1 < lines.length && crosses(lines[i], lines[i + 1]);
    if ((CRASH.test(lines[i]) || fromPrev || intoNext) && n++ < CRASH_LINES) shown.push(cut(lines[i], CRASH_CHARS));
    fromPrev = intoNext;
  }
  return { n, shown };
}

const stepText = (s, lead = '') => {
  const failed = `${lead}failed${s.exit ? ` (exit code ${s.exit})` : ''}`, log = `    every line of the step is in its job's own log: ${s.url}`;
  if (!s.lines) return [`${failed}, its lines could not be split out of the job log`, log];
  const named = s.named ? `; names ${s.named} failing test(s), listed on their own` : '';
  if (!s.lines.length) return [`${failed}${named}; printed nothing but the test runner's own lines`, log];
  const { n, shown } = crashLines(s.lines);
  return [`${failed}${named}; ${s.lines.length} line(s) not the test runner's own:`, ...lineBlock(s.lines),
    ...(n ? [`    the ${n} line(s) of them with a crash marker, each cut at ${CRASH_CHARS} characters:`, ...block(shown.join('\n'))] : []),
    ...(n > CRASH_LINES ? [`    and ${n - CRASH_LINES} more line(s) with a crash marker`] : []), log];
};

const ownBlock = (o) => (o.lines.length ? [`    the run's ${o.lines.length} line(s) not the test runner's own:`, ...lineBlock(o.lines)] : []);
const outcome = (o) => ({
  failed: () => [`failed, ${times(o.texts.length)}:`, ...textBlocks(o.texts), ...ownBlock(o)],
  ambiguous: () => [`ambiguous: the name occurs ${times(o.n)} in the file; each occurrence's line, in order:`,
    ...block(o.seen.map((t) => cut(t.line, LINE_CHARS)).join('\n')),
    ...(o.texts.length ? [`    its failing-tests list names it ${times(o.texts.length)}:`, ...textBlocks(o.texts)] : []), ...ownBlock(o)],
  passed: () => ['passed'],
  skipped: () => [`skipped: ${o.line}`],
  todo: () => [`todo: ${o.line}`],
  unlisted: () => ['incomplete evidence: a failure line of its tree that no entry of the failing-tests list names in this file:', ...block(o.line),
    o.keys.length ? `    the list names: ${o.keys.join('; ')}` : '    the run printed no failing-tests list', ...ownBlock(o)],
  absent: () => [`the run did not report this test${o.marks.length ? `; its failing tests: ${o.marks.join('; ')}` : ''}`],
  ran: () => [o.tests.failed.length ? `its failing tests: ${o.tests.failed.map((t) => t.mark).join('; ')}` : 'no failing test'],
  'not run': () => [`not run: ${o.why}`],
  'no result': () => [`no result: ${o.why}`],
})[o.state]();

/** One failure's lines: what it is, then each view of it under its own label. */
function entry(f) {
  const item = (label, [first, ...rest]) => [`  - ${label}: ${first}`, ...rest];
  if (f.kind === 'incomplete') return [`- job ${f.job}: ${f.conclusion}; ${f.base.why}`];
  if (f.kind === 'job') return [`- job ${f.job}: failed with no failing step`, ...item('base CI', [f.base.why])];
  if (f.kind === 'step') {
    const base = f.base.state === 'failed' ? stepText(f.base, 'failed there too: ') : [f.base.why];
    return [`- step "${f.step}" of ${f.job}`, ...item('head CI', stepText(f)), ...item('base CI', base)];
  }
  const head = item('head CI', [`failed, ${times(f.texts.length)}:`, ...textBlocks(f.texts)]), base = item('base CI', [f.base.why]);
  if (f.file) {
    return [`- test ${f.key} (${f.job})`, head, base, item('alone at the head', outcome(f.alone.head)),
      f.alone.base ? item('alone at the base', outcome(f.alone.base)) : []].flat();
  }
  const why = f.unlisted ? 'incomplete evidence: a failure line of the test tree that no entry of the failing-tests list took'
    : 'its entry in the failing-tests list has no "test at" line';
  const alone = f.alone.length
    ? ['  - alone at the head, each file the job\'s failing-tests list names (the CI log does not say which one holds this test):',
      ...f.alone.map(({ file, run }) => `    - ${file}: ${outcome(run).join('\n')}`)]
    : ['  - alone at the head: not run: the job\'s failing-tests list names no file'];
  return [`- test ${f.key} (${f.job}): file unknown from the CI log; ${why}`, ...head, ...base, ...alone];
}

/** Which section a result goes in, by what its runs alone gave (a test) or what it is. */
function groupOf(r) {
  if (r.kind === 'incomplete') return 'incomplete';
  if (r.kind !== 'test') return 'ci';
  if (!r.file) return 'unknown';
  const { head, base } = r.alone;
  if (head.state === 'ambiguous' || base?.state === 'ambiguous') return 'ambiguous';
  if (head.state === 'failed') return base.state === 'passed' ? 'head' : base.state === 'failed' ? 'both' : 'nobase';
  return head.state === 'passed' ? 'notalone' : 'nohead';
}
const GROUPS = [
  ['head', 'failed alone at the head and passed alone at the base', 'failed alone at the head, passed alone at the base'],
  ['both', 'failed alone at both (texts shown, compare them)', 'failed alone at the head and at the base: compare the texts'],
  ['nobase', 'failed alone at the head with no result at the base', 'failed alone at the head, no result at the base'],
  ['ambiguous', 'ambiguous: the name occurs more than once in its file run alone', 'ambiguous: the name occurs more than once in its file run alone, each occurrence shown'],
  ['unknown', 'with the file unknown from the CI log', 'file unknown from the CI log'],
  ['nohead', 'with no result alone at the head', 'no result alone at the head'],
  ['notalone', 'did not fail alone at the head', 'did not fail alone at the head'],
  ['ci', 'failing steps and jobs', 'failing steps and jobs, next to the merge base\'s CI run'],
];

/** The counts that make the run red (kanban #5404), a test counted once at most: fresh, failed alone at the head and passed alone at the
 * base (a name that occurs more than once: more of it failed at the head than at the base); onlyHead, failed alone at the head where the
 * base gave no pass or fail (no such test or file there, or its run gave no result); late, not run alone at one side for the time budget;
 * noHead, no pass or fail alone at the head; green, red in the run at the head and passed alone at the head; silent, the jobs, not the
 * tests, that failed, were cancelled (their time limit) or timed out and whose log names no failing test. A test whose file the log does
 * not name is compared with nothing at the base: it counts in late, noHead or green only (green: a file run alone passed a test of that
 * name and none failed it). Failed at both does not count, nor does a failing step of a job that named a failing test, nor a skipped job.
 * A run that a newer push replaced is not judged: ci.yml's new-reds job does not run in a cancelled run, and a run that another stood on
 * has no cancelled job (same-tree.mjs). */
export function newReds(results) {
  const n = { fresh: 0, onlyHead: 0, late: 0, noHead: 0, green: 0, silent: new Set(results.filter((r) => r.silent).map((r) => r.job)).size };
  const late = (o) => o?.state === 'not run' && o.why.includes('over the time budget');
  // how often a run alone saw the test fail; null: it gave neither a pass nor a fail
  const fails = (o) => (o.state === 'passed' ? 0 : o.state === 'failed' ? o.texts.length
    : o.state === 'ambiguous' ? Math.max(o.texts.length, o.seen.filter((t) => t.state === 'failed').length) : null);
  for (const r of results.filter((x) => x.kind === 'test')) {
    if (!r.file) {
      const runs = r.alone.map((a) => a.run);
      if (runs.some(late)) n.late++;
      else if (!runs.length || runs.some((o) => o.state !== 'ran')) n.noHead++;
      else {
        const states = runs.flatMap((o) => o.tests?.tree ?? []).filter((t) => t.name === treeName(r.key)).map((t) => t.state);
        if (states.includes('passed') && !states.includes('failed')) n.green++;
      }
      continue;
    }
    const { head, base } = r.alone;
    if (late(head) || late(base)) { n.late++; continue; }
    const atHead = fails(head);
    if (atHead === null) n.noHead++;
    else if (!atHead) n.green++;
    else {
      const atBase = fails(base);
      if (atBase === null) n.onlyHead++;
      else if (atHead > atBase) n.fresh++;
    }
  }
  return n;
}

export const SUMMARY_BYTES = 1_000_000;   // GitHub keeps 1 MiB of a step's summary
const bytes = (lines) => lines.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);
const labelOf = (r) => (r.kind === 'test' ? `test ${r.key} (${r.job})` : r.kind === 'step' ? `step "${r.step}" of ${r.job}` : `job ${r.job}`);

/** render()'s lines, or one line naming what and the error it threw: one entry that throws leaves every other entry shown. */
function shown(what, render) {
  try { return render(); } catch (e) { return [`- ${what}: not shown, rendering it threw: ${cut(String(e?.message ?? e).split('\n')[0], LINE_CHARS)}`]; }
}
const sorted = (r) => { try { return groupOf(r); } catch { return 'unsorted'; } };

/** The summary's lines: the counts, the failures by section, the incomplete jobs, then each merge base CI job read with its own failures.
 * history: baseHistory's map, or why it was not read. The lines take at most budget bytes, as long as the counts, the section titles and
 * the notice fit in it: past it an entry is named only, with the link to its job's own log, or left out when even that does not fit, and
 * a notice under the counts says how many. */
export function report(results, history = new Map(), budget = Infinity) {
  const by = Map.groupBy(results, sorted), n = (g) => by.get(g)?.length ?? 0;
  const unlisted = results.filter((r) => r.unlisted).length;
  const counts = GROUPS.map(([g, said]) => `${n(g)} ${said}${g === 'unknown' && unlisted ? ` (${unlisted} of them incomplete evidence)` : ''}`);
  const lines = [`${results.length - n('incomplete')} failures at head: ${counts.join(', ')}; ${n('incomplete')} incomplete jobs${n('unsorted') ? `; ${n('unsorted')} could not be sorted` : ''}`];
  const sections = [...GROUPS, ['unsorted', '', 'could not be sorted'], ['incomplete', '', 'incomplete jobs']].filter(([g]) => n(g))
    .map(([g, , title]) => ({ title: ['', `### ${title} (${n(g)})`], entries: by.get(g).map((r) => ({ what: labelOf(r), url: r.url, render: () => entry(r) })) }));
  const read = typeof history === 'string' ? [] : [...history.values()].filter((j) => j.tests);
  if (read.length) {
    sections.push({ title: ['', '### merge base CI: each job\'s own failures, not matched to any test above'],
      entries: read.map((j) => ({ what: `${j.name} at the merge base`, url: j.url, render: () => (j.tests.failed.length
        ? [`- ${j.name}: ${j.conclusion}; its failing-tests list, each entry up to its first stack frame:`, ...lineBlock(j.tests.failed.flatMap((t) => t.text.split('\n')))]
        : [`- ${j.name}: ${j.conclusion}; its log names no failing test`]) })) });
  }
  const total = sections.reduce((sum, s) => sum + s.entries.length, 0);
  const notice = (named, dropped) => `Over this summary's budget of ${budget} bytes, of ${total} entries: ${named} by name only, with the link to its job's own log, ${dropped} left out.`;
  let left = budget - bytes(lines) - bytes([notice(total, total)]) - sections.reduce((sum, s) => sum + bytes(s.title), 0), named = 0, dropped = 0;
  for (const s of sections) {
    for (const l of s.title) lines.push(l);
    for (const { what, url, render } of s.entries) {
      const full = shown(what, render), stub = [`- ${what}: not shown, over this summary's budget; its job's own log: ${url}`];
      const fits = bytes(full) <= left ? full : bytes(stub) <= left ? stub : [];
      if (fits === stub) named++; else if (fits !== full) dropped++;
      for (const l of fits) lines.push(l);
      left -= bytes(fits);
    }
  }
  if (named || dropped) lines.splice(1, 0, notice(named, dropped));
  return lines;
}

/** How a job's test file runs alone: { pkg, pre: [shell commands run first, once per tree], argv }, or null when no package runs it. The
 * node shards and perf run arena-node's test command; a suite job (one part of it too) its package's `npm test`: the build steps first, then the test
 * command with the file in place of the globs; checks the test command of the one package that holds the file, with no build step (its
 * freshness tests read dist as committed). */
export function planFor(job, file, root = HEAD_DIR) {
  const suite = /^suite \(([\w-]+)(?:, [\d/]+)?\)$/.exec(job)?.[1];
  const holders = readdirSync(join(root, 'packages')).filter((p) => existsSync(join(root, 'packages', p, file)));
  const pkg = /^(node \(\d+\)|perf)$/.test(job) ? 'arena-node' : suite ?? (holders.length === 1 ? holders[0] : null);
  if (!pkg) return null;
  const steps = JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8')).scripts.test.split('&&').map((s) => s.trim());
  const runner = steps.pop().split(/\s+/).filter((a) => !a.includes('*'));
  return { pkg, pre: suite ? steps : [], argv: [process.execPath, ...runner.slice(1), '--test-concurrency=1', file] };
}

// The env of the PR's builds and tests: no token for the PR's code, and no NODE_TEST_CONTEXT, which makes a nested node --test report
// to its parent runner instead of printing
const childEnv = () => { const { NODE_TEST_CONTEXT: _, GITHUB_TOKEN: _t, GH_TOKEN: _g, ...env } = process.env; return env; };

/** Runs one file alone in the tree dir, for at most timeout ms: { state: 'ran', tests: testsOf of its output, lines: its own lines }, or
 * 'no result' (timedOut, or it did not print its counts), or 'not run' when no process started. */
export function runAlone(dir, plan, timeout) {
  // setsid(1) makes the run a process group of its own, killed whole once the run returns: a SIGKILL to node --test alone leaves its test
  // file's process running (uutils timeout, Ubuntu 26.04's, sends -s KILL to its child only)
  const cwd = join(dir, 'packages', plan.pkg);
  const r = spawnSync('setsid', plan.argv, { cwd, env: childEnv(), encoding: 'utf8', maxBuffer: 1 << 28, timeout, killSignal: 'SIGKILL' });
  if (!r.pid) return notRun(`could not start in ${cwd}: ${r.error?.message ?? 'no process'}`);
  try { process.kill(-r.pid, 'SIGKILL'); } catch { /* every process of the run has ended */ }
  if (r.error?.code === 'ETIMEDOUT') return { state: 'no result', timedOut: true };
  const out = (r.stdout ?? '').split('\n').map(clean);
  if (!out.some((l) => /^ℹ fail \d+/.test(l))) return { state: 'no result', why: `did not run to its counts (${r.status === null ? r.signal : `exit ${r.status}`})` };
  return { state: 'ran', tests: testsOf(out.join('\n')), lines: ownLines(out) };
}

/** Runs a plan's build steps in the tree at dir, each bounded by the time left() gives just before it: null when all exit 0, else what failed. */
export function build(dir, plan, left) {
  for (const cmd of plan.pre) {
    const timeout = left();
    if (timeout <= 0) return `${cmd}: not started, over the time budget`;
    const r = spawnSync('sh', ['-c', cmd], { cwd: join(dir, 'packages', plan.pkg), env: childEnv(), encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
    if (r.status !== 0) return `${cmd}: ${r.status === null ? `stopped (${r.signal ?? r.error?.code})` : `exit ${r.status}`} ${(r.stderr ?? '').trim().split('\n').at(-1) ?? ''}`.trim();
  }
  return null;
}

export async function main(argv) {
  const arg = (name, env) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : process.env[env]; };
  const runId = arg('run', 'GITHUB_RUN_ID'), base = arg('base', 'GITHUB_BASE_REF'), repo = arg('repo', 'GITHUB_REPOSITORY');
  const baseDir = arg('base-dir', 'NEW_REDS_BASE_DIR');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const budgetMin = Number(arg('budget-min', 'NEW_REDS_BUDGET_MIN') || BUDGET_MIN);
  if (!runId || !base || !repo || !token || !baseDir) throw new Error('needs --run, --base, --repo (or the GITHUB_ variables), --base-dir and GH_TOKEN or GITHUB_TOKEN');
  const deadline = Date.now() + budgetMin * 60_000, left = () => deadline - Date.now();
  const dirs = { head: HEAD_DIR, base: resolve(baseDir) };
  const missing = existsSync(dirs.base) ? null : `the merge base checkout ${dirs.base} is missing`;
  const sha = (dir, n = 40) => { const r = spawnSync('git', ['rev-parse', `--short=${n}`, 'HEAD'], { cwd: dir, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
  const api = async (path, text = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'new-reds' } });
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return text ? r.text() : r.json();
  };
  /** A run's completed jobs that test, the log only of those wanted(job) picks. */
  const jobsOf = async (id, wanted) => {
    const { jobs } = await api(`actions/runs/${id}/jobs?per_page=100`);
    return Promise.all(jobs.filter((j) => j.status === 'completed' && !['tree', 'new-reds'].includes(j.name))
      .map(async (j) => jobOf(j, wanted(j) ? await api(`actions/jobs/${j.id}/logs`, true) : null)));
  };
  const self = await api(`actions/runs/${runId}`);
  const mergeBase = missing ? null : sha(dirs.base);
  const jobs = await jobsOf(runId, (j) => !['success', 'skipped'].includes(j.conclusion));
  const failed = jobs.filter((j) => j.conclusion !== 'success').map((j) => j.name);
  let history = `not read: ${missing ?? `the merge base checkout ${dirs.base} has no commit`}`, atBase = null, stoodOn = null;
  if (mergeBase) {
    ({ workflow_runs: atBase } = await api(`actions/workflows/${self.workflow_id}/runs?head_sha=${mergeBase}&event=push&status=completed&per_page=10`));
    const ran = (j) => failed.includes(j.name) && ['success', 'failure'].includes(j.conclusion);
    // a run of only what its change can reach has other files in node (3) than the merge base's: every part of that cut that failed there is read
    const wanted = (j) => ran(j) || !!cutOf(j.name) && j.conclusion === 'failure' && failed.some((f) => cutOf(f) === cutOf(j.name));
    const read = await Promise.all(atBase.map(async (b) => ({ sha: b.head_sha, jobs: await jobsOf(b.id, wanted) })));
    // a push run that stood on a pull request's run of the same tree ran no test job: that run's jobs are the merge base's
    if (!read.some((r) => r.jobs.some(ran))) {
      stoodOn = await api(`git/commits/${mergeBase}`).then((c) => findRun(api, c.parents[1].sha, c.tree.sha)).catch(() => null);
      if (stoodOn) read.push({ sha: mergeBase, jobs: await jobsOf(stoodOn.id, wanted) });
    }
    history = baseHistory(read, mergeBase);
  }

  const runs = [];
  const only = arg('only') && new RegExp(arg('only'));
  const results = check(failuresOfRun(jobs).filter((f) => !only || only.test(f.key)), history, {
    plan: (job, file) => planFor(job, file),
    prepare: (side, p) => build(dirs[side], p, left),
    runFile: (side, p, timeout) => {
      if (side === 'base' && missing) return notRun(missing);
      if (!existsSync(join(dirs[side], 'packages', p.pkg, p.argv.at(-1)))) return { state: 'no result', why: `the file is not in the ${side}` };
      const t0 = Date.now(), r = runAlone(dirs[side], p, timeout), s = (Date.now() - t0) / 1000;
      runs.push({ side, s, timeout, ...r });
      console.log(`${side} ${p.pkg} ${p.argv.at(-1)}: ${r.state === 'ran' ? `${r.tests.failed.length} failed` : r.timedOut ? 'stopped by its time limit' : `${r.state}: ${r.why}`} (${s.toFixed(1)} s)`);
      return r;
    },
    deadline, budgetMin,
  });

  const foot = ['', `This job is red when a number in its last line is above zero; a test red alone at both sides does not count, nor does a failing step of a job that named a failing test, nor a skipped job. It matches no test of one log to a test of another. Head ${sha(dirs.head, 10)}, merge base with ${base} ${mergeBase?.slice(0, 10) ?? `unknown (${missing ?? 'no commit'})`}: ${atBase ? `${atBase.length} completed push run(s) of this workflow there${stoodOn ? `, and the pull request run of its tree ${stoodOn.url}` : ''}` : 'its CI run not read'}.`];
  const started = runs.filter((r) => r.state !== 'not run'), count = (side) => started.filter((r) => r.side === side).length;
  const secs = started.map((r) => r.s);
  foot.push(started.length ? `Run alone: ${count('head')} test file(s) at the head, ${count('base')} at the merge base, ${secs.reduce((a, b) => a + b, 0).toFixed(0)} s in all, the longest ${secs.reduce((a, b) => Math.max(a, b)).toFixed(1)} s.`
    : 'Run alone: no test file.');
  const capped = started.filter((r) => r.timedOut && r.timeout === CAP_MS).length, late = started.filter((r) => r.timedOut && r.timeout !== CAP_MS).length;
  if (capped) foot.push(`${capped} run(s) alone stopped by the per-file cap of ${CAP_MS / 1000} s.`);
  if (late) foot.push(`${late} run(s) alone stopped by the time budget of ${budgetMin} min.`);
  const unstarted = runs.length - started.length;
  if (unstarted) foot.push(`${unstarted} run(s) alone could not start, not counted above.`);
  const over = results.filter((r) => (Array.isArray(r.alone) ? r.alone.map((a) => a.run) : [r.alone?.head, r.alone?.base]).some((o) => o?.why === `over the time budget of ${budgetMin} min`)).length;
  if (over) foot.push(`${over} test(s) not run alone at one side or both: over the time budget of ${budgetMin} min.`);
  if (!results.some((r) => r.kind === 'test')) foot.push('No failed test in the logs of this run: nothing was run alone.');
  // the verdict is the last line: what a reader of the red job sees without the log
  const n = newReds(results), noBase = missing ?? (mergeBase ? null : `the merge base checkout ${dirs.base} has no commit`);
  const red = Boolean(noBase) || Object.values(n).some(Boolean);
  foot.push(`Verdict: ${red ? 'RED' : 'green'}: ${n.fresh} new red(s), ${n.onlyHead} red only at the head, ${n.late} not run alone for lack of time, ${n.noHead} with no result alone at the head, ${n.green} red here, green alone, ${n.silent} job(s) that named no test${noBase ? `; no merge base to compare with: ${noBase}` : ''}.`);
  const text = [...report(results, history, SUMMARY_BYTES - bytes(foot)), ...foot].join('\n');
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  return red ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => {
  console.error(e.message);
  process.exitCode = 2;
  // the reason on the run's page too; a summary that cannot be written changes neither the exit code nor the line above
  try { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Verdict: RED: new-reds could not judge this run: ${cut(String(e.message).split('\n')[0], LINE_CHARS)}\n`); } catch { /* said on stderr */ }
});
